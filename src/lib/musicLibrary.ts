export type MusicTrackStatus = 'draft' | 'review' | 'approved' | 'on_air' | 'archived';
export type MusicProjectStatus = 'in_progress' | 'complete' | 'archived';
export type MusicUsagePermission = 'unknown' | 'personal_only' | 'broadcast' | 'commercial';
export type MusicAssetKind = 'master' | 'stem';

export interface MusicProject {
  id: string;
  title: string;
  description: string;
  genre: string;
  status: MusicProjectStatus;
  createdAt: number;
  updatedAt: number;
}

export interface MusicTrack {
  id: string;
  projectId: string | null;
  familyId: string;
  parentTrackId: string | null;
  version: number;
  kind: MusicAssetKind;
  title: string;
  genre: string;
  tempoBpm: number | null;
  durationSeconds: number | null;
  key: string;
  mood: string;
  provider: string;
  providerModel: string;
  providerPrompt: string;
  licenseName: string;
  rightsHolder: string;
  usagePermission: MusicUsagePermission;
  status: MusicTrackStatus;
  favorite: boolean;
  mimeType: string;
  audioBytes: number;
  audioBlob: Blob;
  artworkBlob: Blob | null;
  generatedText: string;
  createdAt: number;
  updatedAt: number;
}

export interface MusicPlaylist {
  id: string;
  title: string;
  trackIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface SaveMusicTrackInput {
  projectId?: string | null;
  versionOfTrackId?: string | null;
  parentTrackId?: string | null;
  kind?: MusicAssetKind;
  title: string;
  genre: string;
  tempoBpm?: number | null;
  durationSeconds?: number | null;
  key?: string;
  mood?: string;
  provider?: string;
  providerModel?: string;
  providerPrompt?: string;
  licenseName?: string;
  rightsHolder?: string;
  usagePermission?: MusicUsagePermission;
  status?: MusicTrackStatus;
  mimeType?: string;
  audioBlob: Blob;
  artworkBlob?: Blob | null;
  generatedText?: string;
}

const DB_NAME = 'aetheris-music-library';
const DB_VERSION = 1;
const PROJECTS = 'projects';
const TRACKS = 'tracks';
const PLAYLISTS = 'playlists';
const VALID_TRACK_STATUS: MusicTrackStatus[] = ['draft', 'review', 'approved', 'on_air', 'archived'];
const VALID_PROJECT_STATUS: MusicProjectStatus[] = ['in_progress', 'complete', 'archived'];
const VALID_PERMISSION: MusicUsagePermission[] = ['unknown', 'personal_only', 'broadcast', 'commercial'];
const VALID_KINDS: MusicAssetKind[] = ['master', 'stem'];
const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
const MAX_ARTWORK_BYTES = 20 * 1024 * 1024;
let databasePromise: Promise<IDBDatabase> | null = null;

function makeId(prefix: string): string {
  const randomPart = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${randomPart}`;
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser.'));
  }
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROJECTS)) {
        const store = db.createObjectStore(PROJECTS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains(TRACKS)) {
        const store = db.createObjectStore(TRACKS, { keyPath: 'id' });
        store.createIndex('projectId', 'projectId');
        store.createIndex('familyId', 'familyId');
        store.createIndex('status', 'status');
        store.createIndex('favorite', 'favorite');
        store.createIndex('kind', 'kind');
        store.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains(PLAYLISTS)) {
        const store = db.createObjectStore(PLAYLISTS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        databasePromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      databasePromise = null;
      reject(request.error ?? new Error('Unable to open the local music library.'));
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error('The local music library is blocked by another open tab. Close older Aetheris tabs and retry.'));
    };
  });
  return databasePromise;
}

function runTransaction<T>(
  storeNames: string | string[],
  mode: IDBTransactionMode,
  schedule: (transaction: IDBTransaction, setResult: (result: T) => void) => void
): Promise<T> {
  return new Promise(async (resolve, reject) => {
    let db: IDBDatabase;
    try {
      db = await openDatabase();
    } catch (error) {
      reject(error);
      return;
    }
    let result: T;
    let resultIsSet = false;
    let transaction: IDBTransaction | null = null;
    try {
      const activeTransaction = db.transaction(storeNames, mode);
      transaction = activeTransaction;
      activeTransaction.oncomplete = () => {
        if (!resultIsSet) {
          reject(new Error('The local music-library transaction completed without a result.'));
        } else {
          resolve(result);
        }
      };
      const transactionFailure = (fallback: string) => {
        const cause = activeTransaction.error;
        if (cause?.name === 'QuotaExceededError') {
          return new Error('Browser storage is full. Export a library backup, download originals, or free device storage, then retry. Existing library records were not intentionally deleted.');
        }
        return cause ?? new Error(fallback);
      };
      activeTransaction.onerror = () => reject(transactionFailure('The local music-library transaction failed.'));
      activeTransaction.onabort = () => reject(transactionFailure('The local music-library transaction was aborted.'));
      schedule(activeTransaction, (value) => {
        result = value;
        resultIsSet = true;
      });
    } catch (error) {
      try { transaction?.abort(); } catch { /* The transaction may already be closed. */ }
      reject(error);
    }
  });
}

function requiredText(value: string, label: string, maxLength: number): string {
  const clean = value.trim();
  if (!clean || clean.length > maxLength) {
    throw new Error(`${label} must contain 1 to ${maxLength} characters.`);
  }
  return clean;
}

export async function listMusicProjects(): Promise<MusicProject[]> {
  return runTransaction(PROJECTS, 'readonly', (transaction, setResult) => {
    const request = transaction.objectStore(PROJECTS).getAll();
    request.onsuccess = () => setResult((request.result as MusicProject[]).sort((a, b) => b.updatedAt - a.updatedAt));
  });
}

export async function saveMusicProject(input: {
  id?: string;
  title: string;
  description?: string;
  genre?: string;
  status?: MusicProjectStatus;
}): Promise<MusicProject> {
  const now = Date.now();
  const status = input.status ?? 'in_progress';
  if (!VALID_PROJECT_STATUS.includes(status)) throw new Error('Choose a valid project status.');
  const project: MusicProject = {
    id: input.id || makeId('project'),
    title: requiredText(input.title, 'Project title', 120),
    description: (input.description ?? '').trim().slice(0, 2_000),
    genre: (input.genre ?? '').trim().slice(0, 80),
    status,
    createdAt: now,
    updatedAt: now,
  };
  return runTransaction(PROJECTS, 'readwrite', (transaction, setResult) => {
    const store = transaction.objectStore(PROJECTS);
    const getRequest = store.get(project.id);
    getRequest.onsuccess = () => {
      const previous = getRequest.result as MusicProject | undefined;
      const saved = previous
        ? { ...project, createdAt: previous.createdAt }
        : project;
      store.put(saved);
      setResult(saved);
    };
  });
}

export async function updateMusicProjectStatus(id: string, status: MusicProjectStatus): Promise<MusicProject> {
  if (!VALID_PROJECT_STATUS.includes(status)) throw new Error('Choose a valid project status.');
  return runTransaction(PROJECTS, 'readwrite', (transaction, setResult) => {
    const store = transaction.objectStore(PROJECTS);
    const request = store.get(id);
    request.onsuccess = () => {
      const project = request.result as MusicProject | undefined;
      if (!project) return;
      const updated = { ...project, status, updatedAt: Date.now() };
      store.put(updated);
      setResult(updated);
    };
  });
}

export async function listMusicTracks(): Promise<MusicTrack[]> {
  return runTransaction(TRACKS, 'readonly', (transaction, setResult) => {
    const request = transaction.objectStore(TRACKS).getAll();
    request.onsuccess = () => setResult((request.result as MusicTrack[]).sort((a, b) => b.updatedAt - a.updatedAt));
  });
}

export async function saveMusicTrack(input: SaveMusicTrackInput): Promise<MusicTrack> {
  if (!(input.audioBlob instanceof Blob) || input.audioBlob.size === 0) {
    throw new Error('Choose a non-empty audio file before saving.');
  }
  if (input.audioBlob.size > MAX_AUDIO_BYTES) throw new Error('Audio files must be 100 MiB or smaller.');
  if (input.artworkBlob && input.artworkBlob.size > MAX_ARTWORK_BYTES) throw new Error('Artwork files must be 20 MiB or smaller.');
  const mimeType = (input.mimeType || input.audioBlob.type || 'application/octet-stream').toLowerCase();
  if (!mimeType.startsWith('audio/')) {
    throw new Error('The selected file does not have an audio MIME type.');
  }
  const kind = input.kind ?? 'master';
  if (!VALID_KINDS.includes(kind)) throw new Error('Choose a valid master or stem asset type.');
  if (kind === 'stem' && !input.parentTrackId) throw new Error('A stem must be linked to a parent track.');
  const title = requiredText(input.title, 'Track title', 120);
  const genre = requiredText(input.genre, 'Genre', 80);
  const status = input.status ?? 'draft';
  const usagePermission = input.usagePermission ?? 'unknown';
  if (!VALID_TRACK_STATUS.includes(status)) throw new Error('Choose a valid production status.');
  if (!VALID_PERMISSION.includes(usagePermission)) throw new Error('Choose a valid usage permission.');
  const tempoBpm = input.tempoBpm === undefined || input.tempoBpm === null ? null : Number(input.tempoBpm);
  if (tempoBpm !== null && (!Number.isInteger(tempoBpm) || tempoBpm < 40 || tempoBpm > 220)) {
    throw new Error('Tempo must be between 40 and 220 BPM.');
  }
  const durationSeconds = input.durationSeconds === undefined || input.durationSeconds === null ? null : Number(input.durationSeconds);
  if (durationSeconds !== null && (!Number.isFinite(durationSeconds) || durationSeconds < 0 || durationSeconds > 60 * 60)) {
    throw new Error('Duration must be between 0 and 3600 seconds.');
  }

  const [allTracks, allProjects] = await Promise.all([listMusicTracks(), listMusicProjects()]);
  if (input.projectId && !allProjects.some((project) => project.id === input.projectId)) {
    throw new Error('The selected production project no longer exists.');
  }
  if (kind === 'stem') {
    const stemParent = allTracks.find((track) => track.id === input.parentTrackId);
    if (!stemParent || stemParent.kind !== 'master') {
      throw new Error('Choose an existing master track as the stem parent.');
    }
  }
  if (kind === 'master' && input.parentTrackId) throw new Error('A master track cannot have a stem parent.');
  const parent = input.versionOfTrackId
    ? allTracks.find((track) => track.id === input.versionOfTrackId)
    : undefined;
  if (input.versionOfTrackId && !parent) throw new Error('The selected version family no longer exists.');
  if (parent && parent.kind !== kind) throw new Error('Versions must keep the same asset type (master or stem).');
  if (parent?.kind === 'stem' && parent.parentTrackId !== input.parentTrackId) {
    throw new Error('A stem revision must remain linked to the same parent master.');
  }
  if (parent && (input.projectId || null) !== parent.projectId) {
    throw new Error('A new version must remain in the same production project as its existing version family.');
  }
  const familyId = parent?.familyId ?? makeId('track-family');
  const now = Date.now();
  const track: MusicTrack = {
    id: makeId(kind),
    projectId: input.projectId || null,
    familyId,
    parentTrackId: input.parentTrackId || null,
    version: parent ? 0 : 1,
    kind,
    title,
    genre,
    tempoBpm,
    durationSeconds,
    key: (input.key ?? '').trim().slice(0, 24),
    mood: (input.mood ?? '').trim().slice(0, 160),
    provider: (input.provider ?? '').trim().slice(0, 120) || 'User import',
    providerModel: (input.providerModel ?? '').trim().slice(0, 120),
    providerPrompt: (input.providerPrompt ?? '').trim().slice(0, 4_000),
    licenseName: (input.licenseName ?? '').trim().slice(0, 200),
    rightsHolder: (input.rightsHolder ?? '').trim().slice(0, 160),
    usagePermission,
    status,
    favorite: false,
    mimeType,
    audioBytes: input.audioBlob.size,
    audioBlob: input.audioBlob,
    artworkBlob: input.artworkBlob ?? null,
    generatedText: (input.generatedText ?? '').trim().slice(0, 12_000),
    createdAt: now,
    updatedAt: now,
  };
  return runTransaction(TRACKS, 'readwrite', (transaction, setResult) => {
    const store = transaction.objectStore(TRACKS);
    if (!parent) {
      store.put(track);
      setResult(track);
      return;
    }
    const familyRequest = store.index('familyId').getAll(IDBKeyRange.only(familyId));
    familyRequest.onsuccess = () => {
      const familyTracks = familyRequest.result as MusicTrack[];
      const saved = {
        ...track,
        version: Math.max(0, ...familyTracks.map((familyTrack) => familyTrack.version)) + 1,
      };
      store.put(saved);
      setResult(saved);
    };
  });
}

export async function updateMusicTrack(id: string, patch: Partial<Pick<MusicTrack, 'status' | 'favorite'>>): Promise<MusicTrack> {
  if (patch.status !== undefined && !VALID_TRACK_STATUS.includes(patch.status)) throw new Error('Choose a valid production status.');
  return runTransaction(TRACKS, 'readwrite', (transaction, setResult) => {
    const store = transaction.objectStore(TRACKS);
    const request = store.get(id);
    request.onsuccess = () => {
      const track = request.result as MusicTrack | undefined;
      if (!track) return;
      const updated = { ...track, ...patch, updatedAt: Date.now() };
      store.put(updated);
      setResult(updated);
    };
  });
}

export async function deleteMusicTrack(id: string): Promise<void> {
  await runTransaction([TRACKS, PLAYLISTS], 'readwrite', (transaction, setResult) => {
    const tracks = transaction.objectStore(TRACKS);
    tracks.delete(id);
    const playlists = transaction.objectStore(PLAYLISTS);
    let tracksScanned = false;
    let playlistsScanned = false;
    const finishIfReady = () => {
      if (tracksScanned && playlistsScanned) setResult(undefined);
    };
    const trackRequest = tracks.getAll();
    trackRequest.onsuccess = () => {
      const now = Date.now();
      for (const track of trackRequest.result as MusicTrack[]) {
        if (track.parentTrackId === id) tracks.put({ ...track, parentTrackId: null, updatedAt: now });
      }
      tracksScanned = true;
      finishIfReady();
    };
    const playlistRequest = playlists.getAll();
    playlistRequest.onsuccess = () => {
      for (const playlist of playlistRequest.result as MusicPlaylist[]) {
        if (!playlist.trackIds.includes(id)) continue;
        const trackIds = playlist.trackIds.filter((trackId) => trackId !== id);
        playlists.put({ ...playlist, trackIds, updatedAt: Date.now() });
      }
      playlistsScanned = true;
      finishIfReady();
    };
  });
}

export async function listMusicPlaylists(): Promise<MusicPlaylist[]> {
  return runTransaction(PLAYLISTS, 'readonly', (transaction, setResult) => {
    const request = transaction.objectStore(PLAYLISTS).getAll();
    request.onsuccess = () => setResult((request.result as MusicPlaylist[]).sort((a, b) => b.updatedAt - a.updatedAt));
  });
}

export async function createMusicPlaylist(titleInput: string): Promise<MusicPlaylist> {
  const now = Date.now();
  const playlist: MusicPlaylist = {
    id: makeId('playlist'),
    title: requiredText(titleInput, 'Playlist title', 120),
    trackIds: [],
    createdAt: now,
    updatedAt: now,
  };
  return runTransaction(PLAYLISTS, 'readwrite', (transaction, setResult) => {
    transaction.objectStore(PLAYLISTS).put(playlist);
    setResult(playlist);
  });
}

export async function addMusicTrackToPlaylist(playlistId: string, trackId: string): Promise<MusicPlaylist> {
  return runTransaction(PLAYLISTS, 'readwrite', (transaction, setResult) => {
    const store = transaction.objectStore(PLAYLISTS);
    const request = store.get(playlistId);
    request.onsuccess = () => {
      const playlist = request.result as MusicPlaylist | undefined;
      if (!playlist) return;
      const updated = {
        ...playlist,
        trackIds: playlist.trackIds.includes(trackId) ? playlist.trackIds : [...playlist.trackIds, trackId],
        updatedAt: Date.now(),
      };
      store.put(updated);
      setResult(updated);
    };
  });
}

export async function requestPersistentMusicStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export interface MusicStorageEstimate {
  usage: number | null;
  quota: number | null;
}

export async function getMusicStorageEstimate(): Promise<MusicStorageEstimate> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return { usage: null, quota: null };
  try {
    const estimate = await navigator.storage.estimate();
    return {
      usage: typeof estimate.usage === 'number' ? estimate.usage : null,
      quota: typeof estimate.quota === 'number' ? estimate.quota : null,
    };
  } catch {
    return { usage: null, quota: null };
  }
}

export async function replaceMusicLibrary(
  projects: MusicProject[],
  tracks: MusicTrack[],
  playlists: MusicPlaylist[]
): Promise<void> {
  await runTransaction([PROJECTS, TRACKS, PLAYLISTS], 'readwrite', (transaction, setResult) => {
    const projectStore = transaction.objectStore(PROJECTS);
    const trackStore = transaction.objectStore(TRACKS);
    const playlistStore = transaction.objectStore(PLAYLISTS);
    projectStore.clear();
    trackStore.clear();
    playlistStore.clear();
    for (const project of projects) projectStore.put(project);
    for (const track of tracks) trackStore.put(track);
    for (const playlist of playlists) playlistStore.put(playlist);
    setResult(undefined);
  });
}
