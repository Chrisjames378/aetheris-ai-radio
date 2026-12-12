import assert from 'node:assert/strict';
import testCase from 'node:test';
import { attachTrackToProduction, createProductionLink, loadProductionLink, saveProductionLink } from '../src/lib/productionWorkflowBridge.ts';

class MemoryStorage {
  value: string | null = null;
  getItem() { return this.value; }
  setItem(_key: string, value: string) { this.value = value; }
}

testCase('creates a producer workflow with the same ID as its library project', () => {
  const link = createProductionLink('project-1',{title:'Night Drive',genre:'D&B',mood:'Atmospheric',vocalMode:'instrumental',creativeDirection:'Breakbeats'},100);
  assert.equal(link.producer.id,'project-1');
  assert.equal(link.producer.stage,'concept');
});

testCase('persists and restores linked workflow and track identifiers', () => {
  const storage = new MemoryStorage();
  const link = createProductionLink('project-2',{title:'Deep Signal',genre:'Dubstep',mood:'Dark',vocalMode:'instrumental',creativeDirection:'Bass'},100);
  const attached = attachTrackToProduction(link,'master-1');
  saveProductionLink(attached,storage);
  assert.deepEqual(loadProductionLink('project-2',storage),attached);
  assert.deepEqual(loadProductionLink('project-2',storage)?.evidence,{});
});

testCase('deduplicates track references and rejects invalid IDs', () => {
  const link = createProductionLink('project-3',{title:'Chill',genre:'Ambient',mood:'Soft',vocalMode:'undecided',creativeDirection:'Airy'},100);
  assert.deepEqual(attachTrackToProduction(attachTrackToProduction(link,'track-1'),'track-1').trackIds,['track-1']);
  assert.throws(()=>attachTrackToProduction(link,' '));
});
