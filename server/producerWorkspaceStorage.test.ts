import assert from 'node:assert/strict';
import test from 'node:test';
import { clearProducerWorkspace, loadProducerWorkspace, saveProducerWorkspace, type StorageLike } from '../src/lib/producerWorkspaceStorage.ts';
import { createProducerProject } from '../src/lib/producerWorkflow.ts';

class MemoryStorage implements StorageLike {
  value: string | null = null;
  failWrites = false;
  getItem() { return this.value; }
  setItem(_key: string, value: string) {
    if (this.failWrites) throw new Error('quota');
    this.value = value;
  }
  removeItem() { this.value = null; }
}

function sampleDraft() {
  return {
    brief: { title: 'Night Drive', genre: 'Electronic', mood: 'Atmospheric', bpm: '122', key: 'A minor', duration: '180', vocalMode: 'instrumental' as const, creativeDirection: 'Warm pads and crisp drums' },
    project: createProducerProject({
      id: 'producer-test-1',
      brief: { title: 'Night Drive', genre: 'Electronic', mood: 'Atmospheric', targetBpm: 122, targetKey: 'A minor', durationSeconds: 180, vocalMode: 'instrumental', creativeDirection: 'Warm pads and crisp drums' },
      createdAt: 1000,
    }),
    evidence: { composition: [{ id: 'structure', note: 'Structure reviewed', verifiedByUser: true }] },
  };
}

test('saves and restores a validated producer project and its gate evidence', () => {
  const storage = new MemoryStorage();
  const draft = sampleDraft();
  assert.deepEqual(saveProducerWorkspace(storage, draft), { ok: true });
  const loaded = loadProducerWorkspace(storage);
  assert.equal(loaded.ok, true);
  if (loaded.ok) assert.deepEqual(loaded.draft, draft);
});

test('does not overwrite malformed or unsupported saved drafts', () => {
  const storage = new MemoryStorage();
  storage.value = '{"version":99,"draft":{}}';
  const before = storage.value;
  const loaded = loadProducerWorkspace(storage);
  assert.equal(loaded.ok, false);
  assert.equal(storage.value, before);
});

test('reports storage quota failures without throwing', () => {
  const storage = new MemoryStorage();
  storage.failWrites = true;
  const result = saveProducerWorkspace(storage, sampleDraft());
  assert.equal(result.ok, false);
});

test('rejects invalid evidence and oversized serialized drafts', () => {
  const storage = new MemoryStorage();
  const invalid = sampleDraft();
  (invalid.evidence.composition as unknown as Array<{ id: string; note: string; verifiedByUser: boolean }>)[0].verifiedByUser = 'yes' as unknown as boolean;
  assert.equal(saveProducerWorkspace(storage, invalid).ok, false);
  storage.value = ' '.repeat(512 * 1024 + 1);
  assert.equal(loadProducerWorkspace(storage).ok, false);
});

test('clears a corrupt saved draft only through the explicit reset operation', () => {
  const storage = new MemoryStorage();
  storage.value = 'corrupt';
  const result = clearProducerWorkspace(storage);
  assert.deepEqual(result, { ok: true });
  assert.equal(storage.value, null);
});
