import type { StationGenreSpec } from '../types/radio';

export interface StationProfile {
  id: 'drum_and_bass' | 'dubstep' | 'chillstep' | 'chill';
  name: string;
  genreLabel: string;
  description: string;
  subgenres: string[];
  soundDirection: string;
  genreSpec: StationGenreSpec;
  defaultEnergy: number;
  djPresentation: string;
}

export const ADDITIONAL_STATION_PROFILES: readonly StationProfile[] = [
  {
    id: 'drum_and_bass',
    name: 'D&B Frequency',
    genreLabel: 'Drum & Bass',
    description: 'Rolling breaks, deep sub-bass and evolving electronic soundscapes.',
    subgenres: ['Liquid', 'Atmospheric', 'Dancefloor', 'Neurofunk'],
    soundDirection: 'Fast breakbeats, controlled sub-bass, syncopated percussion, evolving pads and clean transitions.',
    genreSpec: { bpmRange: [160, 176], swingRange: [0.02, 0.14], aesthetic: 'Propulsive, detailed and bass-forward', rhythmHint: 'Broken 2-step drum patterns with syncopated ghost notes and a stable sub foundation.', accentHex: '#35B7A5', secondaryHex: '#153E4B' },
    defaultEnergy: 0.78,
    djPresentation: 'Confident, energetic specialist DJ with concise transitions and scene-aware track introductions.',
  },
  {
    id: 'dubstep',
    name: 'Dubstep Reactor',
    genreLabel: 'Dubstep',
    description: 'Weighty low end, half-time grooves and expressive bass design.',
    subgenres: ['Deep', 'Melodic', 'Classic', '140 Bass'],
    soundDirection: 'Half-time drums, spacious syncopation, modulated bass, strong sub separation and deliberate drops.',
    genreSpec: { bpmRange: [135, 150], swingRange: [0, 0.12], aesthetic: 'Heavy, spacious and rhythmically dramatic', rhythmHint: 'Half-time kick and snare with syncopated bass phrases and controlled low-frequency space.', accentHex: '#A879F5', secondaryHex: '#34214F' },
    defaultEnergy: 0.82,
    djPresentation: 'Bass-focused presenter who builds anticipation without overtalking drops.',
  },
  {
    id: 'chillstep',
    name: 'Chillstep Horizons',
    genreLabel: 'Chillstep',
    description: 'Melodic bass music with warm atmosphere and emotional progression.',
    subgenres: ['Melodic', 'Ambient', 'Vocal', 'Cinematic'],
    soundDirection: 'Gentle half-time drums, lyrical synth leads, warm pads, rounded bass and spacious reverb.',
    genreSpec: { bpmRange: [70, 110], swingRange: [0, 0.1], aesthetic: 'Emotive, spacious and melodic', rhythmHint: 'Relaxed half-time percussion with soft transient shaping and flowing melodic phrases.', accentHex: '#65A9E8', secondaryHex: '#1D3856' },
    defaultEnergy: 0.42,
    djPresentation: 'Warm, reflective host with calm pacing and minimal interruption.',
  },
  {
    id: 'chill',
    name: 'Chill / Ambient',
    genreLabel: 'Chill',
    description: 'A calm destination for lo-fi, ambient, downtempo and restorative listening.',
    subgenres: ['Lo-fi', 'Ambient', 'Downtempo', 'Study', 'Sleep'],
    soundDirection: 'Soft transients, gentle grooves, evolving textures, low perceived loudness and long-form ambience.',
    genreSpec: { bpmRange: [60, 105], swingRange: [0, 0.18], aesthetic: 'Soft, spacious and restorative', rhythmHint: 'Sparse percussion or beatless textures with restrained dynamics and slow harmonic movement.', accentHex: '#8CA9A0', secondaryHex: '#283C3A' },
    defaultEnergy: 0.22,
    djPresentation: 'Quiet, unobtrusive companion voice with long music-led intervals.',
  },
] as const;

export function getAdditionalStationProfile(id: string): StationProfile | undefined {
  return ADDITIONAL_STATION_PROFILES.find((profile) => profile.id === id);
}
