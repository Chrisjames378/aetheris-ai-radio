import test from 'node:test';
import assert from 'node:assert/strict';
import { planAutomaticDjQueue } from '../src/lib/automaticDjQueue.ts';

const track = (id:string, overrides:Record<string,unknown>={}) => ({
  id, title: id, tempoBpm: 140, key: '8A', energy: 0.5, durationSeconds: 180, genre: 'Electronic', ...overrides,
});

test('builds deterministic unique queue and keeps requested opening track first', () => {
  const tracks = [track('a'),track('b',{tempoBpm:142,key:'9A'}),track('c',{tempoBpm:90,key:'2B'}),track('d')];
  const first = planAutomaticDjQueue(tracks,{startTrackId:'c'});
  const second = planAutomaticDjQueue(tracks,{startTrackId:'c'});
  assert.equal(first[0].track.id,'c');
  assert.deepEqual(first.map((entry)=>entry.track.id),second.map((entry)=>entry.track.id));
  assert.equal(new Set(first.map((entry)=>entry.track.id)).size,4);
  assert.deepEqual(first.map((entry)=>entry.position),[1,2,3,4]);
});

test('recognises half-time and double-time tempo relationships', () => {
  const queue = planAutomaticDjQueue([track('a',{tempoBpm:140}),track('b',{tempoBpm:70})]);
  assert.equal(queue[1].transitionFromPrevious?.bpmDifference,0);
});

test('provides harmonic compatibility and bounded transition overlap', () => {
  const queue = planAutomaticDjQueue([track('a',{key:'8A',durationSeconds:40}),track('b',{key:'9A',durationSeconds:50})],{maxOverlapSeconds:10});
  assert.equal(queue[1].transitionFromPrevious?.keyCompatibility,'nearby');
  assert.equal(queue[1].transitionFromPrevious?.overlapSeconds,8);
});

test('handles missing metadata, empty inputs and clamps options', () => {
  assert.deepEqual(planAutomaticDjQueue([]),[]);
  const queue = planAutomaticDjQueue([track('a',{tempoBpm:null,key:null,energy:null}),track('b',{tempoBpm:NaN,key:'not-a-key',energy:4})],{targetEnergy:5,maxTracks:200,maxOverlapSeconds:99});
  assert.equal(queue.length,2);
  assert.equal(queue[1].transitionFromPrevious?.keyCompatibility,'unknown');
  assert.equal(queue[1].transitionFromPrevious?.overlapSeconds,12);
});

test('ignores duplicate and malformed track IDs without repeating queue items', () => {
  const queue = planAutomaticDjQueue([track('a'),track('a',{title:'duplicate'}),{id:'',title:'bad'},track('b')]);
  assert.deepEqual(queue.map((entry)=>entry.track.id),['a','b']);
});
