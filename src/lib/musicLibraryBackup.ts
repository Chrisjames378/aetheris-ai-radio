import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  listMusicPlaylists,
  listMusicProjects,
  listMusicTracks,
  replaceMusicLibrary,
  type MusicAssetKind,
  type MusicProject,
  type MusicProjectStatus,
  type MusicPlaylist,
  type MusicTrack,
  type MusicTrackStatus,
  type MusicUsagePermission,
} from './musicLibrary';

const BACKUP_FORMAT = 'aetheris-music-library-backup';
const BACKUP_VERSION = 1;
const MAX_BACKUP_BYTES = 200 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_ARTWORK_BYTES = 20 * 1024 * 1024;
const MAX_TRACKS = 2_000;
const TRACK_STATUSES: MusicTrackStatus[] = ['draft', 'review', 'approved', 'on_air', 'archived'];
const PROJECT_STATUSES: MusicProjectStatus[] = ['in_progress', 'complete', 'archived'];
const PERMISSIONS: MusicUsagePermission[] = ['unknown', 'personal_only', 'broadcast', 'commercial'];
const ASSET_KINDS: MusicAssetKind[] = ['master', 'stem'];

type TrackMetadata = Omit<MusicTrack, 'audioBlob' | 'artworkBlob'> & {
  audioPath: string;
  artworkPath: string | null;
  artworkMimeType: string | null;
  audioSha256: string;
  artworkSha256: string | null;
};

interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  projects: MusicProject[];
  tracks: TrackMetadata[];
  playlists: MusicPlaylist[];
}

export interface MusicLibraryRestoreResult {
  projects: number;
  tracks: number;
  playlists: number;
  totalMediaBytes: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function requiredString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(`Backup validation failed: ${label} is invalid.`);
  }
  return value;
}

function requiredFiniteNumber(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
    throw new Error(`Backup validation failed: ${label} is invalid.`);
  }
  return value;
}

function safeId(value: unknown, label: string): string {
  const id = requiredString(value, label, 180);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error(`Backup validation failed: ${label} contains unsafe characters.`);
  return id;
}

async function sha256(blob: Blob): Promise<string> {
  const bytes = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function makeBlob(bytes: Uint8Array, mimeType: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: mimeType });
}

export async function exportMusicLibraryBackup(): Promise<Blob> {
  const [projects, tracks, playlists] = await Promise.all([
    listMusicProjects(),
    listMusicTracks(),
    listMusicPlaylists(),
  ]);
  if (tracks.length > MAX_TRACKS) throw new Error(`Backup export is limited to ${MAX_TRACKS} tracks at a time.`);

  const files: Record<string, Uint8Array> = {};
  const trackMetadata: TrackMetadata[] = [];
  let totalMediaBytes = 0;
  for (const track of tracks) {
    if (track.audioBlob.size === 0 || track.audioBlob.size > 100 * 1024 * 1024) {
      throw new Error(`Backup export stopped because “${track.title}” has an invalid audio file size.`);
    }
    totalMediaBytes += track.audioBlob.size + (track.artworkBlob?.size ?? 0);
    if (totalMediaBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new Error('This backup is larger than the 256 MiB safe export limit. Download original files individually or export fewer assets at a time.');
    }
    const audioPath = `assets/${track.id}.audio`;
    files[audioPath] = new Uint8Array(await track.audioBlob.arrayBuffer());
    const artworkPath = track.artworkBlob ? `assets/${track.id}.artwork` : null;
    if (track.artworkBlob) files[artworkPath!] = new Uint8Array(await track.artworkBlob.arrayBuffer());
    const { audioBlob: _audioBlob, artworkBlob: _artworkBlob, ...metadata } = track;
    trackMetadata.push({
      ...metadata,
      audioPath,
      artworkPath,
      artworkMimeType: track.artworkBlob?.type || null,
      audioSha256: await sha256(track.audioBlob),
      artworkSha256: track.artworkBlob ? await sha256(track.artworkBlob) : null,
    });
  }

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    projects,
    tracks: trackMetadata,
    playlists,
  };
  const manifestBytes = strToU8(JSON.stringify(manifest));
  if (manifestBytes.byteLength > MAX_MANIFEST_BYTES) throw new Error('Backup metadata exceeds the safe size limit.');
  files['manifest.json'] = manifestBytes;

  const zipped = zipSync(files, { level: 0 });
  if (zipped.byteLength > MAX_BACKUP_BYTES) {
    throw new Error('The ZIP backup exceeds the 200 MiB browser export limit. Download original files individually or export fewer assets at a time.');
  }
  return new Blob([zipped], { type: 'application/zip' });
}

function parseProject(value: unknown): MusicProject {
  if (!isRecord(value)) throw new Error('Backup validation failed: project record is malformed.');
  const status = value.status;
  if (typeof status !== 'string' || !PROJECT_STATUSES.includes(status as MusicProjectStatus)) {
    throw new Error('Backup validation failed: project status is invalid.');
  }
  return {
    id: safeId(value.id, 'project ID'),
    title: requiredString(value.title, 'project title', 120),
    description: typeof value.description === 'string' ? value.description.slice(0, 2_000) : '',
    genre: typeof value.genre === 'string' ? value.genre.slice(0, 80) : '',
    status: status as MusicProjectStatus,
    createdAt: requiredFiniteNumber(value.createdAt, 'project created time'),
    updatedAt: requiredFiniteNumber(value.updatedAt, 'project updated time'),
  };
}

function parseTrack(value: unknown): TrackMetadata {
  if (!isRecord(value)) throw new Error('Backup validation failed: track record is malformed.');
  if (typeof value.kind !== 'string' || !ASSET_KINDS.includes(value.kind as MusicAssetKind)) {
    throw new Error('Backup validation failed: asset kind is invalid.');
  }
  if (typeof value.status !== 'string' || !TRACK_STATUSES.includes(value.status as MusicTrackStatus)) {
    throw new Error('Backup validation failed: track status is invalid.');
  }
  if (typeof value.usagePermission !== 'string' || !PERMISSIONS.includes(value.usagePermission as MusicUsagePermission)) {
    throw new Error('Backup validation failed: usage permission is invalid.');
  }
  const id = safeId(value.id, 'track ID');
  const audioPath = `assets/${id}.audio`;
  const artworkPath = value.artworkPath === null ? null : `assets/${id}.artwork`;
  if (value.audioPath !== audioPath || value.artworkPath !== artworkPath) {
    throw new Error('Backup validation failed: media path does not match its track.');
  }
  if (typeof value.audioSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.audioSha256)) {
    throw new Error('Backup validation failed: audio checksum is missing.');
  }
  if (artworkPath && (typeof value.artworkSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.artworkSha256))) {
    throw new Error('Backup validation failed: artwork checksum is missing.');
  }
  if (artworkPath && (typeof value.artworkMimeType !== 'string' || !value.artworkMimeType.startsWith('image/'))) {
    throw new Error('Backup validation failed: artwork MIME type is invalid.');
  }
  const version = requiredFiniteNumber(value.version, 'version number', 1);
  const audioBytes = requiredFiniteNumber(value.audioBytes, 'audio size', 1);
  if (!Number.isInteger(version) || !Number.isInteger(audioBytes)) {
    throw new Error('Backup validation failed: version or audio size is not an integer.');
  }
  return {
    id,
    projectId: value.projectId === null ? null : safeId(value.projectId, 'track project ID'),
    familyId: safeId(value.familyId, 'version family ID'),
    parentTrackId: value.parentTrackId === null ? null : safeId(value.parentTrackId, 'stem parent ID'),
    version,
    kind: value.kind as MusicAssetKind,
    title: requiredString(value.title, 'track title', 120),
    genre: requiredString(value.genre, 'track genre', 80),
    tempoBpm: value.tempoBpm === null ? null : requiredFiniteNumber(value.tempoBpm, 'tempo'),
    durationSeconds: value.durationSeconds === null ? null : requiredFiniteNumber(value.durationSeconds, 'duration'),
    key: typeof value.key === 'string' ? value.key.slice(0, 24) : '',
    mood: typeof value.mood === 'string' ? value.mood.slice(0, 160) : '',
    provider: typeof value.provider === 'string' ? value.provider.slice(0, 120) : 'Imported backup',
    providerModel: typeof value.providerModel === 'string' ? value.providerModel.slice(0, 120) : '',
    providerPrompt: typeof value.providerPrompt === 'string' ? value.providerPrompt.slice(0, 4_000) : '',
    licenseName: typeof value.licenseName === 'string' ? value.licenseName.slice(0, 200) : '',
    rightsHolder: typeof value.rightsHolder === 'string' ? value.rightsHolder.slice(0, 160) : '',
    usagePermission: value.usagePermission as MusicUsagePermission,
    status: value.status as MusicTrackStatus,
    favorite: value.favorite === true,
    mimeType: requiredString(value.mimeType, 'audio MIME type', 120).toLowerCase(),
    audioBytes,
    generatedText: typeof value.generatedText === 'string' ? value.generatedText.slice(0, 12_000) : '',
    createdAt: requiredFiniteNumber(value.createdAt, 'track created time'),
    updatedAt: requiredFiniteNumber(value.updatedAt, 'track updated time'),
    audioPath,
    artworkPath,
    artworkMimeType: typeof value.artworkMimeType === 'string' ? value.artworkMimeType : null,
    audioSha256: value.audioSha256,
    artworkSha256: typeof value.artworkSha256 === 'string' ? value.artworkSha256 : null,
  };
}

function parsePlaylist(value: unknown): MusicPlaylist {
  if (!isRecord(value) || !Array.isArray(value.trackIds) || value.trackIds.length > MAX_TRACKS) {
    throw new Error('Backup validation failed: playlist record is malformed.');
  }
  return {
    id: safeId(value.id, 'playlist ID'),
    title: requiredString(value.title, 'playlist title', 120),
    trackIds: value.trackIds.map((id) => safeId(id, 'playlist track ID')),
    createdAt: requiredFiniteNumber(value.createdAt, 'playlist created time'),
    updatedAt: requiredFiniteNumber(value.updatedAt, 'playlist updated time'),
  };
}

function ensureUnique(values: string[], label: string) {
  if (new Set(values).size !== values.length) throw new Error(`Backup validation failed: duplicate ${label}.`);
}

function preflightZip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimumEocdOffset = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;
  for (let offset = bytes.byteLength - 22; offset >= minimumEocdOffset; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) { eocdOffset = offset; break; }
  }
  if (eocdOffset < 0) throw new Error('Backup validation failed: ZIP directory record is missing. Your current library was not changed.');
  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const directoryDisk = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const directorySize = view.getUint32(eocdOffset + 12, true);
  const directoryOffset = view.getUint32(eocdOffset + 16, true);
  if (diskNumber !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount || entryCount === 0 || entryCount > MAX_TRACKS * 2 + 1 || entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff || directoryOffset + directorySize > eocdOffset) {
    throw new Error('Backup validation failed: unsupported, multi-disk, ZIP64, or oversized archive. Your current library was not changed.');
  }

  let cursor = directoryOffset;
  let uncompressedTotal = 0;
  const centralNames = new Set<string>();
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > directoryOffset + directorySize || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Backup validation failed: malformed ZIP directory. Your current library was not changed.');
    }
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > directoryOffset + directorySize || uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff || localOffset >= directoryOffset) {
      throw new Error('Backup validation failed: unsupported ZIP64 or truncated entry. Your current library was not changed.');
    }
    const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (centralNames.has(name)) throw new Error('Backup validation failed: duplicate archive path. Your current library was not changed.');
    centralNames.add(name);
    const cap = name === 'manifest.json' ? MAX_MANIFEST_BYTES
      : /^assets\/[a-zA-Z0-9_-]+\.audio$/.test(name) ? 100 * 1024 * 1024
        : /^assets\/[a-zA-Z0-9_-]+\.artwork$/.test(name) ? MAX_ARTWORK_BYTES
          : 0;
    if (!cap || uncompressedSize > cap) throw new Error('Backup validation failed: unexpected path or per-file size limit exceeded. Your current library was not changed.');
    uncompressedTotal += uncompressedSize;
    if (uncompressedTotal > MAX_UNCOMPRESSED_BYTES + MAX_MANIFEST_BYTES) {
      throw new Error('Backup validation failed: uncompressed archive exceeds the safe restore limit. Your current library was not changed.');
    }
    cursor = recordEnd;
  }
  if (cursor !== directoryOffset + directorySize || !centralNames.has('manifest.json')) {
    throw new Error('Backup validation failed: directory size or manifest is invalid. Your current library was not changed.');
  }
}

export async function restoreMusicLibraryBackup(file: Blob): Promise<MusicLibraryRestoreResult> {
  if (file.size === 0 || file.size > MAX_BACKUP_BYTES) {
    throw new Error('Choose a non-empty ZIP backup of 200 MiB or smaller.');
  }

  const fileBytes = new Uint8Array(await file.arrayBuffer());
  preflightZip(fileBytes);
  let archive: Record<string, Uint8Array>;
  try {
    archive = unzipSync(fileBytes);
  } catch {
    throw new Error('The backup ZIP is damaged or cannot be opened. Your current library was not changed.');
  }
  const archiveNames = Object.keys(archive);
  if (archiveNames.length < 1 || archiveNames.length > MAX_TRACKS * 2 + 1) {
    throw new Error('Backup validation failed: archive contains too many files. Your current library was not changed.');
  }
  const manifestBytes = archive['manifest.json'];
  if (!manifestBytes || manifestBytes.byteLength > MAX_MANIFEST_BYTES) {
    throw new Error('Backup validation failed: manifest is missing or too large. Your current library was not changed.');
  }

  let raw: unknown;
  try { raw = JSON.parse(strFromU8(manifestBytes)); }
  catch { throw new Error('Backup validation failed: manifest JSON is malformed. Your current library was not changed.'); }
  if (!isRecord(raw) || raw.format !== BACKUP_FORMAT || raw.version !== BACKUP_VERSION ||
      !Array.isArray(raw.projects) || !Array.isArray(raw.tracks) || !Array.isArray(raw.playlists)) {
    throw new Error('Backup validation failed: unsupported format or version. Your current library was not changed.');
  }
  if (raw.tracks.length > MAX_TRACKS) throw new Error(`Backup validation failed: more than ${MAX_TRACKS} tracks.`);

  const projects = raw.projects.map(parseProject);
  const tracks = raw.tracks.map(parseTrack);
  const playlists = raw.playlists.map(parsePlaylist);
  ensureUnique(projects.map((project) => project.id), 'project IDs');
  ensureUnique(tracks.map((track) => track.id), 'track IDs');
  ensureUnique(playlists.map((playlist) => playlist.id), 'playlist IDs');

  const projectIds = new Set(projects.map((project) => project.id));
  const trackIds = new Set(tracks.map((track) => track.id));
  const tracksById = new Map(tracks.map((track) => [track.id, track]));
  for (const track of tracks) {
    if (track.projectId && !projectIds.has(track.projectId)) throw new Error('Backup validation failed: track references a missing project.');
    if (track.kind === 'stem' && track.parentTrackId && (!trackIds.has(track.parentTrackId) || tracksById.get(track.parentTrackId)?.kind !== 'master')) throw new Error('Backup validation failed: stem references a missing master.');
    if (track.kind === 'master' && track.parentTrackId) throw new Error('Backup validation failed: master has a stem parent.');
    if (!track.mimeType.startsWith('audio/')) throw new Error('Backup validation failed: track MIME type is not audio.');
    if (track.audioBytes > 100 * 1024 * 1024) throw new Error('Backup validation failed: audio exceeds 100 MiB.');
  }
  for (const playlist of playlists) {
    if (playlist.trackIds.some((trackId) => !trackIds.has(trackId))) throw new Error('Backup validation failed: playlist references a missing track.');
  }

  const expectedNames = new Set(['manifest.json']);
  let totalMediaBytes = 0;
  const restoredTracks: MusicTrack[] = [];
  for (const track of tracks) {
    expectedNames.add(track.audioPath);
    const audioBytes = archive[track.audioPath];
    if (!audioBytes || audioBytes.byteLength !== track.audioBytes || await sha256(makeBlob(audioBytes, track.mimeType)) !== track.audioSha256) {
      throw new Error(`Backup validation failed: audio integrity check failed for “${track.title}”. Your current library was not changed.`);
    }
    totalMediaBytes += audioBytes.byteLength;
    const audioBlob = makeBlob(audioBytes, track.mimeType);
    let artworkBlob: Blob | null = null;
    if (track.artworkPath) {
      expectedNames.add(track.artworkPath);
      const artworkBytes = archive[track.artworkPath];
      if (!artworkBytes || artworkBytes.byteLength > MAX_ARTWORK_BYTES ||
          await sha256(makeBlob(artworkBytes, track.artworkMimeType || 'image/png')) !== track.artworkSha256) {
        throw new Error(`Backup validation failed: artwork integrity check failed for “${track.title}”. Your current library was not changed.`);
      }
      totalMediaBytes += artworkBytes.byteLength;
      artworkBlob = makeBlob(artworkBytes, track.artworkMimeType || 'image/png');
    }
    if (totalMediaBytes > MAX_UNCOMPRESSED_BYTES) throw new Error('Backup validation failed: media exceeds the 256 MiB restore limit.');
    const { audioPath: _audioPath, artworkPath: _artworkPath, artworkMimeType: _artworkMimeType, audioSha256: _audioHash, artworkSha256: _artworkHash, ...metadata } = track;
    restoredTracks.push({ ...metadata, audioBlob, artworkBlob });
  }
  if (archiveNames.length !== expectedNames.size || archiveNames.some((name) => !expectedNames.has(name))) {
    throw new Error('Backup validation failed: archive contains missing or unexpected files. Your current library was not changed.');
  }

  await replaceMusicLibrary(projects, restoredTracks, playlists);
  return { projects: projects.length, tracks: tracks.length, playlists: playlists.length, totalMediaBytes };
}
