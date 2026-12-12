# Persistent operational telemetry

Operational telemetry is stored as a bounded JSON snapshot on the local filesystem. The default directory is `data/telemetry`; `AETHERIS_TELEMETRY_DIR` may point to a different local directory. No external database, paid service, network call, or production infrastructure change is introduced.

## What is stored

The store currently records server starts and station-cycle success/failure outcomes. The event schema is allowlisted: event type, timestamp, optional station slug, and a small set of numeric metrics. It intentionally rejects arbitrary fields; prompts, dialogue, IP addresses, provider response bodies, credentials, headers, and user identifiers are never recorded. `/api/health` exposes aggregate counts only, not raw event rows or the on-disk path.

The store retains at most 5,000 events for at most seven days, whichever limit is reached first. File and in-memory payloads are revalidated against the allowlist when loaded. A malformed or unreadable telemetry file is ignored without affecting station configuration or startup.

## Durability and failure behavior

Events are buffered in process memory and flushed every two seconds. A flush writes a mode-0600 temporary file, calls `fsync` on the file, atomically renames it over the snapshot, and attempts to `fsync` the containing directory. The store directory is created with mode 0700. Thus, after a successful flush on a local filesystem that honors these operations, the snapshot is complete rather than partially rewritten. A process crash can lose events recorded since the last successful flush (normally up to about two seconds, potentially longer during event-loop stalls or filesystem errors). Failed writes are retried and counted in memory; telemetry failures do not interrupt station operation.

This is local single-process persistence, not replicated storage, a backup, or an absolute guarantee against disk/device failure. It survives a process restart only if the configured directory is on storage retained across that restart. The checked-in Fly configuration has no persistent volume mount; therefore, the default container filesystem does **not** guarantee retention across machine replacement or deployment. The PR deliberately does not add a volume or change infrastructure. An owner must configure a durable mount and set `AETHERIS_TELEMETRY_DIR` there before expecting cross-deployment retention.

Station configuration continues to use the existing persistence code and is not modified by this telemetry store. Telemetry load/write failures remain isolated from it.
