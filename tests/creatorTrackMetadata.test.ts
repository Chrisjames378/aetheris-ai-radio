import { strict as assert } from 'node:assert';
import test from 'node:test';
import { buildGeneratedTrackLibraryInput, type CreatorGenerationSnapshot } from '../src/lib/creatorTrackMetadata';

test('generated audio local-save metadata is derived from its captured request snapshot', () => {
  const requestSnapshot: CreatorGenerationSnapshot = {
    title: 'Night Signals',
    genre: 'Future Garage',
    tempoBpm: 126,
    key: 'A minor',
    mood: 'nocturnal and hopeful',
    durationSeconds: 120,
    creativeDirection: 'Swung drums, warm keys, gradual arrangement.',
    instrumentalOnly: false,
    lyrics: 'Carry me through the night',
    format: 'wav',
  };
  const liveControlsAfterGeneration = {
    genre: 'Bubblegum Pop',
    tempoBpm: 92,
    key: 'C major',
    mood: 'bright and playful',
  };
  const audioBlob = new Blob(['audio-fixture'], { type: 'audio/wav' });
  const savedInput = buildGeneratedTrackLibraryInput({
    title: 'Night Signals',
    provider: 'Google Lyria',
    model: 'lyria-3.5',
    mimeType: 'audio/wav',
    prompt: 'Provider prompt used for the completed request.',
    generatedText: 'Separately returned lyric text.',
  }, audioBlob, 'project-1', requestSnapshot);

  assert.equal(liveControlsAfterGeneration.genre, 'Bubblegum Pop');
  assert.equal(savedInput.genre, requestSnapshot.genre);
  assert.equal(savedInput.tempoBpm, requestSnapshot.tempoBpm);
  assert.equal(savedInput.key, requestSnapshot.key);
  assert.equal(savedInput.mood, requestSnapshot.mood);
  assert.equal(savedInput.projectId, 'project-1');
  assert.equal(savedInput.audioBlob, audioBlob);
  assert.equal(savedInput.generatedText, 'Separately returned lyric text.');
  assert.match(savedInput.providerPrompt ?? '', /Creative direction: Swung drums/);
  assert.match(savedInput.providerPrompt ?? '', /Requested duration: approximately 120 seconds/);
  assert.equal(savedInput.durationSeconds, undefined, 'requested approximate duration must not be stored as measured duration');
});
