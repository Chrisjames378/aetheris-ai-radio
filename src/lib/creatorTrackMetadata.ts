import type { SaveMusicTrackInput } from './musicLibrary';

export interface CreatorGenerationSnapshot {
  title: string;
  genre: string;
  tempoBpm: number;
  key: string;
  mood: string;
  durationSeconds: number;
  creativeDirection: string;
  instrumentalOnly: boolean;
  lyrics: string;
  format: 'mp3' | 'wav';
}

export interface GeneratedAudioMetadata {
  title: string;
  provider: string;
  model: string;
  mimeType: string;
  prompt: string;
  generatedText: string;
}

export function buildGeneratedTrackLibraryInput(
  generated: GeneratedAudioMetadata,
  audioBlob: Blob,
  projectId: string | null,
  snapshot: CreatorGenerationSnapshot
): SaveMusicTrackInput {
  const provenance = [
    generated.prompt.trim(),
    `Requested title: ${snapshot.title}`,
    `Creative direction: ${snapshot.creativeDirection}`,
    `Requested duration: approximately ${snapshot.durationSeconds} seconds.`,
    `Requested format: ${snapshot.format.toUpperCase()}.`,
    snapshot.instrumentalOnly ? 'Instrumental only requested.' : 'Vocals requested.',
    snapshot.lyrics.trim() ? `Custom lyrics supplied: ${snapshot.lyrics.trim()}` : '',
  ].filter(Boolean).join('\n');

  return {
    projectId,
    title: generated.title || snapshot.title,
    genre: snapshot.genre,
    tempoBpm: snapshot.tempoBpm,
    key: snapshot.key,
    mood: snapshot.mood,
    provider: generated.provider,
    providerModel: generated.model,
    providerPrompt: provenance,
    usagePermission: 'unknown',
    status: 'draft',
    mimeType: generated.mimeType,
    audioBlob,
    generatedText: generated.generatedText,
  };
}
