import fs from 'node:fs';
import path from 'node:path';

export const OPERATIONAL_EVENT_TYPES = [
  'server_start',
  'cycle_success',
  'cycle_failure',
  'render_loop_late',
  'audio_write_skipped',
  'encoder_failure',
  'stream_client_reconnect',
  'audio_dropped',
] as const;
export type OperationalEventType = (typeof OPERATIONAL_EVENT_TYPES)[number];

const EVENT_TYPE_SET = new Set<string>(OPERATIONAL_EVENT_TYPES);
const ALLOWED_METRICS = new Set([
  'durationMs',
  'latenessMs',
  'skippedWrites',
  'droppedAudioBlocks',
  'encoderRestarts',
  'renderedSeconds',
  'reconnects',
  'exitCode',
]);
const MAX_EVENTS_DEFAULT = 5000;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_METRIC_VALUE = 1_000_000_000;
const FLUSH_INTERVAL_MS = 2000;
const SCHEMA_VERSION = 1;

export interface OperationalEvent {
  timestamp: number;
  type: OperationalEventType;
  stationId?: string;
  metrics?: Record<string, number>;
}

interface StoreFile {
  version: number;
  events: OperationalEvent[];
}

export interface OperationalTelemetryStoreOptions {
  directory: string;
  maxEvents?: number;
  autoFlush?: boolean;
  now?: () => number;
}

function sanitizeStationId(stationId: unknown): string | undefined {
  if (typeof stationId !== 'string' || !/^[a-z0-9_-]{1,48}$/i.test(stationId)) return undefined;
  return stationId;
}

function sanitizeMetrics(input: unknown): Record<string, number> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!ALLOWED_METRICS.has(key) || typeof value !== 'number' || !Number.isFinite(value)) continue;
    result[key] = Math.min(MAX_METRIC_VALUE, Math.max(-MAX_METRIC_VALUE, value));
  }
  return Object.keys(result).length ? result : undefined;
}

function sanitizeEvent(value: unknown, now: number): OperationalEvent | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.type !== 'string' || !EVENT_TYPE_SET.has(row.type)) return undefined;
  const timestamp = typeof row.timestamp === 'number' && Number.isFinite(row.timestamp)
    ? Math.min(now, Math.max(0, row.timestamp))
    : now;
  const stationId = sanitizeStationId(row.stationId);
  const metrics = sanitizeMetrics(row.metrics);
  return {
    timestamp,
    type: row.type as OperationalEventType,
    ...(stationId ? { stationId } : {}),
    ...(metrics ? { metrics } : {}),
  };
}

export class OperationalTelemetryStore {
  private readonly filePath: string;
  private readonly tempPath: string;
  private readonly maxEvents: number;
  private readonly autoFlush: boolean;
  private readonly now: () => number;
  private events: OperationalEvent[] = [];
  private dirty = false;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private failedFlushes = 0;
  private rejectedEvents = 0;
  private lastPersistedAt: number | null = null;
  private loadFailures = 0;

  constructor(options: OperationalTelemetryStoreOptions) {
    this.filePath = path.join(path.resolve(options.directory), 'operational-telemetry.json');
    this.tempPath = `${this.filePath}.tmp`;
    this.maxEvents = Math.max(1, Math.min(50_000, Math.floor(options.maxEvents ?? MAX_EVENTS_DEFAULT)));
    this.autoFlush = options.autoFlush !== false;
    this.now = options.now ?? Date.now;
    this.load();
    if (this.autoFlush) {
      // One store per process; unref avoids keeping an otherwise-idle process alive.
      this.scheduleFlush();
    }
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreFile>;
      if (parsed.version !== SCHEMA_VERSION || !Array.isArray(parsed.events)) {
        this.loadFailures += 1;
        return;
      }
      const now = this.now();
      this.events = parsed.events
        .map((event) => sanitizeEvent(event, now))
        .filter((event): event is OperationalEvent => Boolean(event && now - event.timestamp <= MAX_AGE_MS))
        .slice(-this.maxEvents);
      this.lastPersistedAt = fs.statSync(this.filePath).mtimeMs;
    } catch {
      // A corrupt/unreadable telemetry file is non-fatal and never changes station state.
      this.loadFailures += 1;
      this.events = [];
    }
  }

  record(type: OperationalEventType, stationId?: string, metrics?: Record<string, number>): void {
    if (!EVENT_TYPE_SET.has(type)) {
      this.rejectedEvents += 1;
      return;
    }
    const event = sanitizeEvent({ timestamp: this.now(), type, stationId, metrics }, this.now());
    if (!event) {
      this.rejectedEvents += 1;
      return;
    }
    this.events.push(event);
    this.prune();
    this.dirty = true;
    this.scheduleFlush();
  }

  private prune(): void {
    const cutoff = this.now() - MAX_AGE_MS;
    this.events = this.events.filter((event) => event.timestamp >= cutoff).slice(-this.maxEvents);
  }

  private scheduleFlush(): void {
    if (!this.autoFlush || this.flushTimer || !this.dirty) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  flush(): boolean {
    if (!this.dirty) return true;
    try {
      this.prune();
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const fd = fs.openSync(this.tempPath, 'w', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({ version: SCHEMA_VERSION, events: this.events } satisfies StoreFile));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(this.tempPath, this.filePath);
      try {
        const dirFd = fs.openSync(path.dirname(this.filePath), 'r');
        try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
      } catch {
        // Some filesystems do not allow directory fsync. Rename still prevents partial JSON.
      }
      this.lastPersistedAt = this.now();
      this.dirty = false;
      return true;
    } catch {
      this.failedFlushes += 1;
      this.dirty = true;
      return false;
    } finally {
      if (this.dirty) this.scheduleFlush();
    }
  }

  snapshot() {
    this.prune();
    const countsByType: Record<string, number> = {};
    const countsByStation: Record<string, number> = {};
    for (const event of this.events) {
      countsByType[event.type] = (countsByType[event.type] ?? 0) + 1;
      if (event.stationId) countsByStation[event.stationId] = (countsByStation[event.stationId] ?? 0) + 1;
    }
    return {
      eventCount: this.events.length,
      countsByType,
      countsByStation,
      lastEventAt: this.events.at(-1)?.timestamp ?? null,
      lastPersistedAt: this.lastPersistedAt,
      failedFlushes: this.failedFlushes,
      loadFailures: this.loadFailures,
      rejectedEvents: this.rejectedEvents,
      retentionMs: MAX_AGE_MS,
      maxEvents: this.maxEvents,
      pendingFlush: this.dirty,
    };
  }

  close(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.flush();
  }
}

const telemetryDirectory = process.env.AETHERIS_TELEMETRY_DIR?.trim() || path.resolve(process.cwd(), 'data', 'telemetry');
export const operationalTelemetry = new OperationalTelemetryStore({ directory: telemetryDirectory });
export const recordOperationalEvent = operationalTelemetry.record.bind(operationalTelemetry);
export const flushOperationalTelemetry = operationalTelemetry.flush.bind(operationalTelemetry);
export const getOperationalTelemetry = operationalTelemetry.snapshot.bind(operationalTelemetry);
