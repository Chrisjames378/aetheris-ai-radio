import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { OperationalTelemetryStore } from './operationalTelemetry.ts';

const tempDirs: string[] = [];
afterEach(() => {
  for (const directory of tempDirs.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function tempDir() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aetheris-telemetry-'));
  tempDirs.push(directory);
  return directory;
}

test('flush persists bounded sanitized events and restores them after restart', () => {
  const directory = tempDir();
  const now = 1_800_000_000_000;
  const first = new OperationalTelemetryStore({ directory, maxEvents: 2, autoFlush: false, now: () => now });
  first.record('cycle_success', 'future_garage', { durationMs: 125, rawPrompt: 999, privateIp: 42 });
  first.record('audio_dropped', 'future_garage', { droppedAudioBlocks: 2 });
  first.record('encoder_failure', 'witchhouse', { exitCode: 1 });
  assert.equal(first.flush(), true);
  assert.equal(first.snapshot().eventCount, 2);

  const filePath = path.join(directory, 'operational-telemetry.json');
  const raw = fs.readFileSync(filePath, 'utf8');
  assert.equal(raw.includes('rawPrompt'), false);
  assert.equal(raw.includes('privateIp'), false);
  assert.equal((fs.statSync(filePath).mode & 0o777).toString(8), '600');

  const second = new OperationalTelemetryStore({ directory, maxEvents: 2, autoFlush: false, now: () => now });
  const summary = second.snapshot();
  assert.equal(summary.eventCount, 2);
  assert.equal(summary.countsByType.encoder_failure, 1);
  assert.equal(summary.countsByStation.witchhouse, 1);
  assert.equal(summary.lastPersistedAt, fs.statSync(filePath).mtimeMs);
});

test('corrupt files are ignored without throwing or exposing their contents', () => {
  const directory = tempDir();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'operational-telemetry.json'), '{not json and no user data should be echoed');
  const store = new OperationalTelemetryStore({ directory, autoFlush: false });
  assert.equal(store.snapshot().eventCount, 0);
  assert.equal(store.snapshot().loadFailures, 1);
  store.record('server_start');
  assert.equal(store.flush(), true);
});

test('filesystem failure is reported in counters and does not throw into the caller', () => {
  const directory = tempDir();
  const blocker = path.join(directory, 'not-a-directory');
  fs.writeFileSync(blocker, 'block');
  const store = new OperationalTelemetryStore({ directory: path.join(blocker, 'child'), autoFlush: false });
  store.record('cycle_failure', 'wave', { durationMs: 500 });
  assert.equal(store.flush(), false);
  assert.equal(store.snapshot().failedFlushes, 1);
  assert.equal(store.snapshot().pendingFlush, true);
});

test('unknown event types and unknown station identifiers cannot inject arbitrary data', () => {
  const store = new OperationalTelemetryStore({ directory: tempDir(), autoFlush: false });
  store.record('cycle_success', '../secret', { durationMs: 12, token: 123, cpuPercent: 99 });
  const summary = store.snapshot();
  assert.equal(summary.eventCount, 1);
  assert.equal(Object.keys(summary.countsByStation).length, 0);
  assert.equal('token' in (summary as unknown as Record<string, unknown>), false);
});
