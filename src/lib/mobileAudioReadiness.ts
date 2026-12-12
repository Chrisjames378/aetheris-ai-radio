export interface AudioReadinessInput {
  audioContextAvailable: boolean; mediaElementAvailable: boolean; secureContext: boolean;
  documentVisible: boolean; networkOnline: boolean; autoplayBlocked?: boolean;
}
export interface AudioReadinessReport { ready: boolean; blockers: string[]; warnings: string[]; }
export function assessMobileAudioReadiness(input: AudioReadinessInput): AudioReadinessReport {
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (!input.mediaElementAvailable) blockers.push('Browser audio playback is unavailable.');
  if (!input.audioContextAvailable) warnings.push('Web Audio processing is unavailable; basic media playback may still work.');
  if (!input.secureContext) warnings.push('This page is not in a secure context; some audio APIs may be restricted.');
  if (!input.documentVisible) warnings.push('The page is backgrounded; Android may suspend audio processing.');
  if (!input.networkOnline) blockers.push('The device is offline.');
  if (input.autoplayBlocked) warnings.push('Playback requires a user tap to satisfy browser autoplay policy.');
  return { ready: blockers.length === 0, blockers, warnings };
}
