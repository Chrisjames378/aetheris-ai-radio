import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const librarySource = await readFile(new URL('../src/lib/musicLibrary.ts', import.meta.url), 'utf8');
const libraryViewSource = await readFile(new URL('../src/components/MusicLibraryView.tsx', import.meta.url), 'utf8');

test('library persistence and UI operations remain local and do not invoke generation', () => {
  for (const source of [librarySource, libraryViewSource]) {
    assert.doesNotMatch(source, /\/api\/music\/generate/);
    assert.doesNotMatch(source, /generateLyriaTrack|GoogleGenAI/);
  }
  assert.match(libraryViewSource, /saveMusicTrack\(/);
});
