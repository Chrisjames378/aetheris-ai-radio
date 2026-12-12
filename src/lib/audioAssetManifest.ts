export type AudioAssetKind = 'master' | 'stem' | 'preview' | 'reference';
export interface AudioAssetManifest {
  id: string; projectId: string; kind: AudioAssetKind; fileName: string;
  mimeType: 'audio/mpeg' | 'audio/wav' | 'audio/ogg' | 'audio/webm';
  byteLength: number; sha256: string; createdAt: number;
  provider: string; model: string; parentAssetId?: string;
  rightsStatus: 'unknown' | 'user-asserted' | 'licensed' | 'public-domain';
}
export function validateAudioAssetManifest(asset: AudioAssetManifest): string[] {
  const errors: string[] = [];
  if (!asset.id.trim() || !asset.projectId.trim()) errors.push('Asset and project IDs are required.');
  if (!asset.fileName.trim() || asset.fileName.includes('/') || asset.fileName.includes('\\\\') || asset.fileName === '.' || asset.fileName === '..') errors.push('File name must be a plain file name.');
  if (!Number.isSafeInteger(asset.byteLength) || asset.byteLength <= 0) errors.push('Asset size must be a positive safe integer.');
  if (!/^[a-f0-9]{64}$/i.test(asset.sha256)) errors.push('SHA-256 must contain exactly 64 hexadecimal characters.');
  if (!Number.isFinite(asset.createdAt) || asset.createdAt < 0) errors.push('Creation timestamp is invalid.');
  if (!asset.provider.trim() || !asset.model.trim()) errors.push('Provider and model provenance are required.');
  if (asset.kind === 'stem' && !asset.parentAssetId?.trim()) errors.push('A stem must reference its parent master.');
  if (asset.kind !== 'stem' && asset.parentAssetId) errors.push('Only stems may reference a parent asset.');
  return errors;
}
