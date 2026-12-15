import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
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
  leaseExpiresAt?: string | null;
  leaseToken?: string | null;
}

const SAFE_ID = /^[a-zA-Z0-9_-]{2,128}$/;
const MAX_QUEUE_ITEMS = 32;

function validateQueueRecords(value: unknown, stationId: string): DurableBroadcastQueueRecord[] {
  if (!Array.isArray(value)) throw new Error('Station queue file is malformed.');
  const queueIds = new Set<string>();
  const idempotencyKeys = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') throw new Error('Station queue record is malformed.');
    const record = item as Partial<DurableBroadcastQueueRecord>;
    if (typeof record.queueId !== 'string' || !SAFE_ID.test(record.queueId)
      || typeof record.stationId !== 'string' || record.stationId !== stationId
      || typeof record.assetId !== 'string' || !SAFE_ID.test(record.assetId)
      || typeof record.ownerId !== 'string' || !SAFE_ID.test(record.ownerId)
      || typeof record.idempotencyKey !== 'string' || record.idempotencyKey.length < 2 || record.idempotencyKey.length > 256
      || !['queued', 'playing', 'completed', 'failed'].includes(String(record.status))
      || !Number.isSafeInteger(record.attempts) || (record.attempts as number) < 0 || (record.attempts as number) > 100
      || typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))
      || typeof record.updatedAt !== 'string' || !Number.isFinite(Date.parse(record.updatedAt))
      || (record.leaseExpiresAt !== undefined && record.leaseExpiresAt !== null
        && (typeof record.leaseExpiresAt !== 'string' || !Number.isFinite(Date.parse(record.leaseExpiresAt))))
      || (record.leaseToken !== undefined && record.leaseToken !== null && (typeof record.leaseToken !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.leaseToken)))
      ) {
      throw new Error('Station queue record failed validation; refusing to mutate queue state.');
    }
    if (queueIds.has(record.queueId) || idempotencyKeys.has(record.idempotencyKey)) {
      throw new Error('Station queue contains duplicate record identities.');
    }
    queueIds.add(record.queueId);
    idempotencyKeys.add(record.idempotencyKey);
  }
  return value as DurableBroadcastQueueRecord[];
}
const LOCK_RETRIES = 80;
const LOCK_RETRY_MS = 25;
const STALE_LOCK_AGE_MS = 5 * 60_000;

async function removeAbandonedLock(lockPath: string): Promise<void> {
  try {
    const info = await stat(lockPath);
    if (Date.now() - info.mtimeMs < STALE_LOCK_AGE_MS) return;
    let pid: unknown;
    try { pid = (JSON.parse(await readFile(lockPath, 'utf8')) as { pid?: unknown }).pid; }
    catch { pid = undefined; }
    if (Number.isSafeInteger(pid) && (pid as number) > 0) {
      try { process.kill(pid as number, 0); return; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return;
      }
    }
    await rm(lockPath, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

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
  const lockToken = randomUUID();
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  for (let attempt = 0; attempt < LOCK_RETRIES; attempt++) {
    try {
      handle = await open(lockPath, 'wx', 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await removeAbandonedLock(lockPath);
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
  if (!handle) throw new Error('Broadcast queue is busy; retry later.');
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, token: lockToken, acquiredAt: new Date().toISOString() }));
    await handle.sync();
    return await action();
  } finally {
    await handle.close();
    // Remove only our own lock: never unlink a replacement acquired after a
    // recovery or filesystem race.
    try {
      const current = JSON.parse(await readFile(lockPath, 'utf8')) as { token?: unknown };
      if (current.token === lockToken) await rm(lockPath, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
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
  async getAsset(ownerId: string, stationId: string, assetId: string): Promise<{ asset: BroadcastMasterAsset; bytes: Buffer } | null> {
    assertSafeId(ownerId, 'owner ID');
    assertSafeId(stationId, 'station ID');
    assertSafeId(assetId, 'asset ID');
    const dir = path.resolve(this.root, ownerId, stationId);
    const manifestPath = path.resolve(dir, `${assetId}.json`);
    assertInside(this.root, manifestPath);
    let asset: BroadcastMasterAsset;
    try { asset = JSON.parse(await readFile(manifestPath, 'utf8')) as BroadcastMasterAsset; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    const expectedMime: Record<string, string[]> = {
      wav: ['audio/wav', 'audio/x-wav'], mp3: ['audio/mpeg', 'audio/mp3'],
      ogg: ['audio/ogg', 'application/ogg'],
    };
    if (asset.assetId !== assetId || asset.ownerId !== ownerId || asset.stationId !== stationId ||
        !['wav', 'mp3', 'ogg'].includes(asset.format) ||
        !Number.isSafeInteger(asset.byteLength) || asset.byteLength < 1 || asset.byteLength > 25 * 1024 * 1024 ||
        !Number.isFinite(asset.durationSeconds) || asset.durationSeconds <= 0 || asset.durationSeconds > 300 ||
        typeof asset.trackId !== 'string' || asset.trackId.trim().length < 2 || asset.trackId.length > 128 ||
        typeof asset.title !== 'string' || !asset.title.trim() || asset.title.length > 160 ||
        typeof asset.genre !== 'string' || !asset.genre.trim() || asset.genre.length > 64 ||
        typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256) ||
        typeof asset.idempotencyKey !== 'string' || asset.idempotencyKey.length < 2 || asset.idempotencyKey.length > 256 ||
        !expectedMime[asset.format]?.includes(asset.mimeType) ||
        !asset.rights || asset.rights.confirmedBy !== ownerId ||
        !['approved', 'on_air'].includes(asset.rights.status) ||
        !['broadcast', 'commercial'].includes(asset.rights.usagePermission) ||
        typeof asset.rights.confirmedAt !== 'string' || !Number.isFinite(Date.parse(asset.rights.confirmedAt)) ||
        typeof asset.ingestedAt !== 'string' || !Number.isFinite(Date.parse(asset.ingestedAt))) {
      throw new Error('Stored broadcast manifest failed validation.');
    }
    const audioPath = path.resolve(dir, `${assetId}.${asset.format}`);
    assertInside(this.root, audioPath);
    const bytes = await readFile(audioPath);
    if (bytes.byteLength !== asset.byteLength || createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
      throw new Error('Stored broadcast audio failed integrity verification.');
    }
    return { asset, bytes };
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
    assertSafeId(stationId, 'station ID');
    assertSafeId(asset.assetId, 'asset ID');
    assertSafeId(asset.ownerId, 'owner ID');
    if (asset.stationId !== stationId) throw new Error('Broadcast asset station does not match the target queue.');
    if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 2 || idempotencyKey.length > 256) {
      throw new Error('Broadcast idempotency key must contain 2 to 256 characters.');
    }
    const file = this.queuePath(stationId);
    const lock = `${file}.lock`;
    await withFileLock(lock, async () => {
      let records: DurableBroadcastQueueRecord[] = [];
      try {
        const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
        records = validateQueueRecords(parsed, stationId);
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
  private async readRecords(file: string): Promise<DurableBroadcastQueueRecord[]> {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      return validateQueueRecords(parsed, path.basename(file, '.json'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  async list(stationId: string): Promise<DurableBroadcastQueueRecord[]> {
    return this.readRecords(this.queuePath(stationId));
  }
  async claimNext(stationId: string, leaseMs = 60_000, maxAttempts = 3): Promise<DurableBroadcastQueueRecord | null> {
    if (!Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 10 * 60_000) throw new Error('Queue lease must be between 5 seconds and 10 minutes.');
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) throw new Error('Queue max attempts must be between 1 and 10.');
    const file = this.queuePath(stationId);
    return withFileLock(`${file}.lock`, async () => {
      const records = await this.readRecords(file);
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      for (const record of records) {
        if (record.status === 'playing' && (!record.leaseExpiresAt || Date.parse(record.leaseExpiresAt) <= nowMs)) {
          record.status = record.attempts >= maxAttempts ? 'failed' : 'queued';
          record.leaseExpiresAt = null;
          record.leaseToken = null;
          record.updatedAt = now;
        }
      }
      const next = records.find((record) => record.status === 'queued');
      if (!next) {
        await writeAtomic(file, JSON.stringify(records));
        return null;
      }
      next.status = 'playing';
      next.attempts += 1;
      next.leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();
      next.leaseToken = randomUUID();
      next.updatedAt = now;
      await writeAtomic(file, JSON.stringify(records));
      return { ...next };
    });
  }
  async complete(stationId: string, queueId: string, leaseToken: string): Promise<void> {
    await this.updateClaim(stationId, queueId, leaseToken, 'completed');
  }
  async fail(stationId: string, queueId: string, leaseToken: string, maxAttempts = 3): Promise<void> {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) throw new Error('Queue max attempts must be between 1 and 10.');
    const file = this.queuePath(stationId);
    await withFileLock(`${file}.lock`, async () => {
      const records = await this.readRecords(file);
      const record = records.find((item) => item.queueId === queueId);
      if (!record || record.status !== 'playing' || !leaseToken || record.leaseToken !== leaseToken || !record.leaseExpiresAt || Date.parse(record.leaseExpiresAt) <= Date.now()) throw new Error('Queue lease is no longer owned by this worker; failure rejected.');
      record.status = record.attempts >= maxAttempts ? 'failed' : 'queued';
      record.leaseExpiresAt = null;
      record.leaseToken = null;
      record.updatedAt = new Date().toISOString();
      await writeAtomic(file, JSON.stringify(records));
    });
  }
  private async updateClaim(stationId: string, queueId: string, leaseToken: string, status: 'completed'): Promise<void> {
    const file = this.queuePath(stationId);
    await withFileLock(`${file}.lock`, async () => {
      const records = await this.readRecords(file);
      const record = records.find((item) => item.queueId === queueId);
      if (!record || record.status !== 'playing' || !leaseToken || record.leaseToken !== leaseToken || !record.leaseExpiresAt || Date.parse(record.leaseExpiresAt) <= Date.now()) throw new Error('Queue lease is no longer owned by this worker; completion rejected.');
      record.status = status;
      record.leaseExpiresAt = null;
      record.leaseToken = null;
      record.updatedAt = new Date().toISOString();
      await writeAtomic(file, JSON.stringify(records));
    });
  }
}
