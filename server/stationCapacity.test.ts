import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { calculateStationCapacity } from '../src/lib/stationCapacity.ts';

const viewSource = await readFile(new URL('../src/components/LiveBroadcastView.tsx', import.meta.url), 'utf8');
const serverSource = await readFile(new URL('../server.ts', import.meta.url), 'utf8');

test('capacity math uses configured core and autonomous counts', () => {
  assert.deepEqual(calculateStationCapacity(4, 4, 8), { current: 4, core: 4, autonomous: 8, total: 12 });
  assert.deepEqual(calculateStationCapacity(5, 4, 8), { current: 5, core: 4, autonomous: 8, total: 12 });
  assert.throws(() => calculateStationCapacity(-1, 4, 8), /non-negative integer/);
  assert.throws(() => calculateStationCapacity(4, 4.5, 8), /non-negative integer/);
});

test('server snapshot and station-founded event share the same capacity calculation', () => {
  assert.equal((serverSource.match(/calculateStationCapacity\(/g) ?? []).length, 2);
});

test('selector is dynamic, handles missing station state, and display cannot create stations or call providers', () => {
  assert.match(viewSource, /Object\.keys\(collective\.stations\)/);
  assert.match(viewSource, /No active station is available/);
  assert.match(viewSource, /Station capacity unavailable/);
  assert.doesNotMatch(viewSource, /\/api\/stations\/found|fetch\(|GoogleGenAI|\/api\/music\/generate/);
});
