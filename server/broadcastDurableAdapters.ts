import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { BroadcastAssetStore, BroadcastMasterAsset, BroadcastStationQueue } from './broadcastLibraryIngest.ts';

export interface DurableBroadcastQueueRecord {
  queueId: string;
  stationId: string;
  assetId: string;
  ownerId: string;
  idempotencyKey: string;
  status: 'queued' | 'playing' | 'completed' | 'failed';
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

const SAFE_ID = /^[a-zA-Z0-9_-]{2,128}$/;
const MAX_QUEUE_ITEMS = 32;
const LOCK_RETRIES = 80;
const LOCK_RETRY_MS = 25;

function assertSafeId(value: string, label: string): void {
  if (!SAFE_ID.test(value)) throw new Error(`Invalid ${label}.`);
}
function assertInside(root: string, target: string): void {
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Storage path escaped its configured root.');
}
async function writeAtomic(target: string, bytes: Uint8Array | string): Promise<void> {
  const temp = `${target}.${randomUUID()}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, target);
    const directory = await open(path.dirname(target), 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
async function withFileLock<T>(lockPath: string, action: () => Promise<T>): Promise<T> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  for (let attempt = 0; attempt < LOCK_RETRIES; attempt++) {
    try {
      handle = await open(lockPath, 'wx', 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
  if (!handle) throw new Error('Broadcast queue is busy; retry later.');
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }));
    await handle.sync();
    return await action();
  } finally {
    await handle.close();
    await rm(lockPath, { force: true });
  }
}

/**
 * Private filesystem-backed object store. Configure root on a persistent,
 * encrypted volume; never expose this directory through static web serving.
 * Files are created with owner-only permissions and atomic rename semantics.
 */
export class FileBroadcastAssetStore implements BroadcastAssetStore {
  private readonly root: string;
  constructor(root = process.env.AETHERIS_BROADCAST_DATA_DIR) {
    if (!root || !path.isAbsolute(root) || root === path.parse(root).root) {
      throw new Error('AETHERIS_BROADCAST_DATA_DIR must be an absolute non-root persistent-volume path.');
    }
    this.root = path.resolve(root, 'assets');
  }
  async initialize(): Promise<void> { await mkdir(this.root, { recursive: true, mode: 0o700 }); }
  async put(asset: BroadcastMasterAsset, bytes: Uint8Array): Promise<boolean> {
    assertSafeId(asset.assetId, 'asset ID');
    assertSafeId(asset.ownerId, 'owner ID');
    assertSafeId(asset.stationId, 'station ID');
    if (bytes.byteLength !== asset.byteLength || createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
      throw new Error('Broadcast asset content hash or length does not match its manifest.');
    }
    const dir = path.resolve(this.root, asset.ownerId, asset.stationId);
    const audioPath = path.resolve(dir, `${asset.assetId}.${asset.format}`);
    const manifestPath = path.resolve(dir, `${asset.assetId}.json`);
    assertInside(this.root, audioPath); assertInside(this.root, manifestPath);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      const existing = JSON.parse(await readFile(manifestPath, 'utf8')) as BroadcastMasterAsset;
      if (existing.sha256 !== asset.sha256 || existing.idempotencyKey !== asset.idempotencyKey) {
        throw new Error('An asset ID already exists with different content.');
      }
      const existingBytes = await readFile(audioPath);
      if (createHash('sha256').update(existingBytes).digest('hex') !== asset.sha256) {
        throw new Error('Existing stored object failed integrity verification.');
      }
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await writeAtomic(audioPath, bytes);
    try {
      await writeAtomic(manifestPath, JSON.stringify(asset));
      return true;
    } catch (error) {
      await rm(audioPath, { force: true });
      throw error;
    }
  }
  async delete(assetId: string): Promise<void> {
    assertSafeId(assetId, 'asset ID');
    // Asset IDs are globally content-derived; find only within the private root.
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
      for (const entry of entries) {
        const target = path.resolve(dir, entry.name); assertInside(this.root, target);
        if (entry.isDirectory()) await walk(target);
        else if (entry.isFile() && (entry.name === `${assetId}.json` || entry.name.startsWith(`${assetId}.`))) await rm(target, { force: true });
      }
    };
    await walk(this.root);
  }
}

/**
 * Single-host durable queue. Every mutation is serialized with an exclusive
 * lock file and committed by fsync + atomic rename. Run one writer instance per
 * volume; multi-region/multi-writer deployments must use a transactional DB.
 */
export class FileBroadcastStationQueue implements BroadcastStationQueue {
  private readonly root: string;
  constructor(root = process.env.AETHERIS_BROADCAST_DATA_DIR) {
    if (!root || !path.isAbsolute(root) || root === path.parse(root).root) {
      throw new Error('AETHERIS_BROADCAST_DATA_DIR must be an absolute non-root persistent-volume path.');
    }
    this.root = path.resolve(root, 'queues');
  }
  async initialize(): Promise<void> { await mkdir(this.root, { recursive: true, mode: 0o700 }); }
  private queuePath(stationId: string): string {
    assertSafeId(stationId, 'station ID');
    const file = path.resolve(this.root, `${stationId}.json`);
    assertInside(this.root, file); return file;
  }
  async enqueue(stationId: string, asset: BroadcastMasterAsset, idempotencyKey: string): Promise<void> {
    const file = this.queuePath(stationId);
    const lock = `${file}.lock`;
    await withFileLock(lock, async () => {
      let records: DurableBroadcastQueueRecord[] = [];
      try {
        const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
        if (!Array.isArray(parsed)) throw new Error('Station queue file is malformed.');
        records = parsed as DurableBroadcastQueueRecord[];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const duplicate = records.find((item) => item.idempotencyKey === idempotencyKey);
      if (duplicate) {
        if (duplicate.assetId !== asset.assetId || duplicate.ownerId !== asset.ownerId) {
          throw new Error('Idempotency key collision detected; queue write rejected.');
        }
        return;
      }
      if (records.filter((item) => item.status === 'queued' || item.status === 'playing').length >= MAX_QUEUE_ITEMS) {
        throw new Error('Station broadcast queue is full.');
      }
      const now = new Date().toISOString();
      records.push({
        queueId: randomUUID(), stationId, assetId: asset.assetId, ownerId: asset.ownerId,
        idempotencyKey, status: 'queued', attempts: 0, createdAt: now, updatedAt: now,
      });
      await writeAtomic(file, JSON.stringify(records));
    });
  }
  async list(stationId: string): Promise<DurableBroadcastQueueRecord[]> {
    const file = this.queuePath(stationId);
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (!Array.isArray(parsed)) throw new Error('Station queue file is malformed.');
      return parsed as DurableBroadcastQueueRecord[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
}
