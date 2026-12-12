import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceProducerStage,
  completeProducerProject,
  createProducerProject,
  ProducerWorkflowError,
  recordProducerDecision,
  setProducerStatus,
} from '../src/lib/producerWorkflow.ts';

const brief = {
  title: 'Night Signal',
  genre: 'future garage',
  mood: 'atmospheric',
  targetBpm: 132,
  targetKey: 'F minor',
  durationSeconds: 180,
  vocalMode: 'instrumental' as const,
  creativeDirection: 'Warm low end, spacious percussion, evolving pads.',
};

function project() {
  return createProducerProject({ id: 'project-1', brief, createdAt: 100 });
}

test('creates a draft at concept stage without invoking a provider', () => {
  const created = project();
  assert.equal(created.stage, 'concept');
  assert.equal(created.status, 'active');
  assert.equal(created.revision, 0);
  assert.deepEqual(created.decisions, []);
});

test('advances through the defined stages one step at a time', () => {
  let current = project();
  for (let i = 0; i < 6; i += 1) {
    current = advanceProducerStage(current, current.revision, 200 + i);
  }
  assert.equal(current.stage, 'ready');
  assert.equal(current.revision, 6);
  assert.throws(() => advanceProducerStage(current, current.revision, 300), ProducerWorkflowError);
});

test('rejects stale revisions instead of overwriting newer work', () => {
  const current = advanceProducerStage(project(), 0, 200);
  assert.throws(
    () => advanceProducerStage(current, 0, 201),
    /Project changed since it was loaded/,
  );
});

test('validates brief constraints and required creative direction', () => {
  assert.throws(() => createProducerProject({
    id: 'bad',
    brief: { ...brief, targetBpm: 500 },
    createdAt: 1,
  }), /Target BPM/);
  assert.throws(() => createProducerProject({
    id: 'bad',
    brief: { ...brief, creativeDirection: ' ' },
    createdAt: 1,
  }), /Creative direction/);
  assert.throws(() => createProducerProject({
    id: 'bad',
    brief: { ...brief, vocalMode: 'unknown' as never },
    createdAt: 1,
  }), /Vocal mode/);
  assert.throws(() => createProducerProject({
    id: 'bad',
    brief: { ...brief, targetKey: ' ' },
    createdAt: 1,
  }), /Target key/);
});

test('records stage-scoped decisions and rejects duplicate or wrong-stage decisions', () => {
  const initial = project();
  const next = recordProducerDecision(initial, 0, {
    id: 'decision-1',
    stage: 'concept',
    note: 'Keep the arrangement restrained.',
    createdAt: 120,
  });
  assert.equal(next.decisions.length, 1);
  assert.throws(() => recordProducerDecision(next, 1, {
    id: 'decision-1',
    stage: 'concept',
    note: 'Duplicate.',
    createdAt: 121,
  }), /already exists/);
  assert.throws(() => recordProducerDecision(next, 1, {
    id: 'decision-2',
    stage: 'mix',
    note: 'Wrong stage.',
    createdAt: 122,
  }), /current stage/);
});

test('pause, block and resume transitions preserve explicit reasons', () => {
  const paused = setProducerStatus(project(), 0, 'paused', 130);
  assert.equal(paused.status, 'paused');
  assert.throws(() => advanceProducerStage(paused, 1, 131), /Only an active project/);
  const blocked = setProducerStatus(paused, 1, 'blocked', 132, 'Waiting for arrangement approval');
  assert.equal(blocked.blockedReason, 'Waiting for arrangement approval');
  const resumed = setProducerStatus(blocked, 2, 'active', 133);
  assert.equal(resumed.status, 'active');
  assert.equal(resumed.blockedReason, undefined);
});

test('completion requires the ready stage and active status', () => {
  assert.throws(() => completeProducerProject(project(), 0, 140), /ready stage/);
  let ready = project();
  for (let i = 0; i < 6; i += 1) ready = advanceProducerStage(ready, ready.revision, 200 + i);
  const completed = completeProducerProject(ready, ready.revision, 300);
  assert.equal(completed.status, 'complete');
  assert.throws(() => setProducerStatus(completed, completed.revision, 'active', 301), /completed project/);
});
