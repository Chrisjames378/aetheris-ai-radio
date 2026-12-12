import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Archive, AudioLines, Download, Heart, HardDrive, ListMusic, Plus, Search, Trash2, Upload } from 'lucide-react';
import {
  addMusicTrackToPlaylist,
  createMusicPlaylist,
  deleteMusicTrack,
  getMusicStorageEstimate,
  listMusicPlaylists,
  listMusicProjects,
  listMusicTracks,
  requestPersistentMusicStorage,
  saveMusicProject,
  saveMusicTrack,
  updateMusicProjectStatus,
  updateMusicTrack,
  type MusicAssetKind,
  type MusicProject,
  type MusicProjectStatus,
  type MusicPlaylist,
  type MusicTrack,
  type MusicTrackStatus,
  type MusicUsagePermission,
} from '../lib/musicLibrary';
import { exportMusicLibraryBackup, restoreMusicLibraryBackup } from '../lib/musicLibraryBackup';

const FIELD_CLASS = 'w-full rounded-md border border-white/12 bg-[#0B0D11] px-3 py-2 text-sm text-[#F1F3F5] outline-none focus:border-amber-500/60';
const LABEL_CLASS = 'mb-1.5 block text-xs font-medium text-[#AEB6C2]';
const TRACK_STATUSES: MusicTrackStatus[] = ['draft', 'review', 'approved', 'on_air', 'archived'];
const PROJECT_STATUSES: MusicProjectStatus[] = ['in_progress', 'complete', 'archived'];
const PERMISSIONS: MusicUsagePermission[] = ['unknown', 'personal_only', 'broadcast', 'commercial'];

function humanize(value: string): string {
  return value.replaceAll('_', ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

function errorText(error: unknown): string {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return 'Browser storage is full or unavailable. Keep a separate backup, free device/browser space, and retry with fewer or smaller files.';
  }
  return error instanceof Error ? error.message : 'The local music library operation failed.';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function MusicAssetCard({
  track,
  versions,
  playlists,
  onFavorite,
  onStatus,
  onDelete,
  onAddToPlaylist,
}: {
  track: MusicTrack;
  versions: number;
  playlists: MusicPlaylist[];
  onFavorite: (track: MusicTrack) => void;
  onStatus: (track: MusicTrack, status: MusicTrackStatus) => void;
  onDelete: (track: MusicTrack) => void;
  onAddToPlaylist: (track: MusicTrack, playlistId: string) => void;
}) {
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [artworkUrl, setArtworkUrl] = useState<string | null>(null);
  const [playlistId, setPlaylistId] = useState('');

  useEffect(() => {
    const nextAudioUrl = URL.createObjectURL(track.audioBlob);
    const nextArtworkUrl = track.artworkBlob ? URL.createObjectURL(track.artworkBlob) : null;
    setAudioUrl(nextAudioUrl);
    setArtworkUrl(nextArtworkUrl);
    return () => {
      URL.revokeObjectURL(nextAudioUrl);
      if (nextArtworkUrl) URL.revokeObjectURL(nextArtworkUrl);
    };
  }, [track.audioBlob, track.artworkBlob]);

  const extension = track.mimeType.includes('wav') ? 'wav' : track.mimeType.includes('mpeg') || track.mimeType.includes('mp3') ? 'mp3' : 'audio';
  const downloadName = `${track.title.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'aetheris-track'}-v${track.version}.${extension}`;

  return (
    <article className="overflow-hidden rounded-xl border border-white/8 bg-[#111419]/90">
      <div className="flex gap-3 p-4">
        {artworkUrl ? <img src={artworkUrl} alt={`${track.title} artwork`} className="h-16 w-16 shrink-0 rounded-md object-cover" /> : <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-md border border-white/8 bg-[#0B0D11] text-amber-300"><AudioLines className="h-6 w-6" aria-hidden="true" /></div>}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="truncate font-semibold text-[#F1F3F5]">{track.title}</h3>
              <p className="mt-1 text-xs text-[#9AA4B2]">v{track.version} · {humanize(track.kind)}{versions > 1 ? ` · ${versions} version${versions === 1 ? '' : 's'}` : ''} · {track.mimeType} · {(track.audioBytes / (1024 * 1024)).toFixed(1)} MiB</p>
            </div>
            <button type="button" onClick={() => onFavorite(track)} aria-label={track.favorite ? 'Remove from favorites' : 'Add to favorites'} className={`rounded-md p-2 ${track.favorite ? 'text-pink-300' : 'text-[#87909C] hover:text-pink-300'}`}><Heart className="h-4 w-4" fill={track.favorite ? 'currentColor' : 'none'} aria-hidden="true" /></button>
          </div>
          <p className="mt-1 truncate text-xs text-[#AEB6C2]">{track.genre}{track.tempoBpm ? ` · ${track.tempoBpm} BPM` : ''}{track.key ? ` · ${track.key}` : ''}{track.mood ? ` · ${track.mood}` : ''}</p>
        </div>
      </div>
      {audioUrl && <div className="px-4 pb-3"><audio controls preload="metadata" className="w-full" src={audioUrl}>Audio playback is not supported by this browser.</audio></div>}
      <div className="grid gap-3 border-t border-white/8 bg-[#0B0D11]/60 p-3 sm:grid-cols-2">
        <label><span className={LABEL_CLASS}>Production status</span><select className={FIELD_CLASS} value={track.status} onChange={(event) => onStatus(track, event.target.value as MusicTrackStatus)}>{TRACK_STATUSES.map((status) => <option key={status} value={status}>{humanize(status)}</option>)}</select></label>
        <label><span className={LABEL_CLASS}>Provider / source</span><div className="rounded-md border border-white/8 bg-[#0B0D11] px-3 py-2 text-sm text-[#C7CED8]">{track.provider}{track.providerModel ? ` · ${track.providerModel}` : ''}</div></label>
        <label><span className={LABEL_CLASS}>License / rights holder</span><div className="rounded-md border border-white/8 bg-[#0B0D11] px-3 py-2 text-sm text-[#C7CED8]">{track.licenseName || 'License not recorded'} · {track.rightsHolder || 'Rights holder not recorded'}</div></label>
        <label><span className={LABEL_CLASS}>Recorded usage permission</span><div className="rounded-md border border-white/8 bg-[#0B0D11] px-3 py-2 text-sm text-[#C7CED8]">{humanize(track.usagePermission)}</div></label>
        {track.parentTrackId && <div className="text-xs text-[#9AA4B2] sm:col-span-2">Stem parent: {track.parentTrackId}</div>}
        {playlists.length > 0 && <label className="sm:col-span-2"><span className={LABEL_CLASS}>Add to playlist</span><div className="flex gap-2"><select className={FIELD_CLASS} value={playlistId} onChange={(event) => setPlaylistId(event.target.value)}><option value="">Choose playlist</option>{playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.title}</option>)}</select><button type="button" disabled={!playlistId} onClick={() => { onAddToPlaylist(track, playlistId); setPlaylistId(''); }} className="rounded-md border border-white/12 px-3 text-xs text-[#D1D5DB] disabled:opacity-40">Add</button></div></label>}
        {track.generatedText && <details className="text-xs text-[#AEB6C2] sm:col-span-2"><summary className="cursor-pointer">Provider text output (lyrics / structure; not audio)</summary><pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-[#080A0D] p-3">{track.generatedText}</pre></details>}
        {track.providerPrompt && <details className="text-xs text-[#AEB6C2] sm:col-span-2"><summary className="cursor-pointer">Creative direction / source notes</summary><p className="mt-2 whitespace-pre-wrap rounded-md bg-[#080A0D] p-3">{track.providerPrompt}</p></details>}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          {audioUrl && <a href={audioUrl} download={downloadName} className="inline-flex items-center gap-2 rounded-md border border-white/12 px-3 py-2 text-xs text-[#F1F3F5] hover:border-amber-400/40"><Download className="h-3.5 w-3.5" aria-hidden="true" />Download audio</a>}
          {artworkUrl && <a href={artworkUrl} download={`${downloadName.replace(/\.[^.]+$/, '')}-artwork`} className="inline-flex items-center gap-2 rounded-md border border-white/12 px-3 py-2 text-xs text-[#F1F3F5] hover:border-amber-400/40"><Download className="h-3.5 w-3.5" aria-hidden="true" />Download artwork</a>}
          <button type="button" onClick={() => onDelete(track)} className="inline-flex items-center gap-2 rounded-md border border-red-400/20 px-3 py-2 text-xs text-red-200 hover:bg-red-500/10"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Delete local asset</button>
        </div>
      </div>
    </article>
  );
}

export function MusicLibraryView() {
  const [projects, setProjects] = useState<MusicProject[]>([]);
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [playlists, setPlaylists] = useState<MusicPlaylist[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [persistentRequested, setPersistentRequested] = useState<boolean | null>(null);
  const [storageEstimate, setStorageEstimate] = useState<{ usage: number | null; quota: number | null }>({ usage: null, quota: null });
  const [projectTitle, setProjectTitle] = useState('');
  const [projectDescription, setProjectDescription] = useState('');
  const [projectGenre, setProjectGenre] = useState('');
  const [projectStatus, setProjectStatus] = useState<MusicProjectStatus>('in_progress');
  const [newPlaylistTitle, setNewPlaylistTitle] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'favorites' | MusicTrackStatus>('all');
  const [projectFilter, setProjectFilter] = useState('all');
  const [playlistFilter, setPlaylistFilter] = useState('all');
  const [assetTitle, setAssetTitle] = useState('');
  const [assetGenre, setAssetGenre] = useState('Electronic');
  const [assetProjectId, setAssetProjectId] = useState('');
  const [assetKind, setAssetKind] = useState<MusicAssetKind>('master');
  const [parentTrackId, setParentTrackId] = useState('');
  const [versionOfTrackId, setVersionOfTrackId] = useState('');
  const [tempoBpm, setTempoBpm] = useState('');
  const [durationSeconds, setDurationSeconds] = useState('');
  const [key, setKey] = useState('');
  const [mood, setMood] = useState('');
  const [provider, setProvider] = useState('User import');
  const [providerModel, setProviderModel] = useState('');
  const [providerPrompt, setProviderPrompt] = useState('');
  const [licenseName, setLicenseName] = useState('');
  const [rightsHolder, setRightsHolder] = useState('');
  const [usagePermission, setUsagePermission] = useState<MusicUsagePermission>('unknown');
  const [assetStatus, setAssetStatus] = useState<MusicTrackStatus>('draft');
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [artworkFile, setArtworkFile] = useState<File | null>(null);
  const [savingAsset, setSavingAsset] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);

  const refresh = useCallback(async () => {
    const [nextProjects, nextTracks, nextPlaylists, nextStorage] = await Promise.all([
      listMusicProjects(), listMusicTracks(), listMusicPlaylists(), getMusicStorageEstimate(),
    ]);
    setProjects(nextProjects);
    setTracks(nextTracks);
    setPlaylists(nextPlaylists);
    setStorageEstimate(nextStorage);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listMusicProjects(), listMusicTracks(), listMusicPlaylists(), getMusicStorageEstimate()])
      .then(([nextProjects, nextTracks, nextPlaylists, nextStorage]) => {
        if (cancelled) return;
        setProjects(nextProjects);
        setTracks(nextTracks);
        setPlaylists(nextPlaylists);
        setStorageEstimate(nextStorage);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(errorText(error));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  const filteredTracks = useMemo(() => {
    const query = search.trim().toLowerCase();
    const chosenPlaylist = playlistFilter === 'all' ? null : playlists.find((playlist) => playlist.id === playlistFilter);
    return tracks.filter((track) => {
      if (statusFilter === 'favorites' && !track.favorite) return false;
      if (statusFilter !== 'all' && statusFilter !== 'favorites' && track.status !== statusFilter) return false;
      if (projectFilter !== 'all' && track.projectId !== projectFilter) return false;
      if (chosenPlaylist && !chosenPlaylist.trackIds.includes(track.id)) return false;
      if (!query) return true;
      const project = projects.find((candidate) => candidate.id === track.projectId);
      const text = [track.title, track.genre, track.key, track.mood, track.provider, track.providerModel, track.licenseName, track.rightsHolder, project?.title, track.kind].join(' ').toLowerCase();
      return text.includes(query);
    });
  }, [tracks, search, statusFilter, projectFilter, playlistFilter, playlists, projects]);

  async function handleCreateProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    try {
      const project = await saveMusicProject({ title: projectTitle, description: projectDescription, genre: projectGenre, status: projectStatus });
      setProjectTitle(''); setProjectDescription(''); setProjectGenre('');
      setAssetProjectId(project.id);
      await refresh();
      setNotice(`Saved production project “${project.title}” in this browser.`);
    } catch (error) { setLoadError(errorText(error)); }
  }

  async function handleCreatePlaylist(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const playlist = await createMusicPlaylist(newPlaylistTitle);
      setNewPlaylistTitle('');
      await refresh();
      setNotice(`Created local playlist “${playlist.title}”.`);
    } catch (error) { setLoadError(errorText(error)); }
  }

  async function handleSaveAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoadError(null); setNotice(null);
    if (!audioFile) { setLoadError('Choose an MP3 or WAV audio file first.'); return; }
    if (assetKind === 'stem' && !parentTrackId) { setLoadError('Select the master track this stem belongs to.'); return; }
    setSavingAsset(true);
    try {
      const mimeType = audioFile.type || (audioFile.name.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/mpeg');
      const saved = await saveMusicTrack({
        projectId: assetProjectId || null,
        versionOfTrackId: versionOfTrackId || null,
        parentTrackId: assetKind === 'stem' ? parentTrackId : null,
        kind: assetKind,
        title: assetTitle,
        genre: assetGenre,
        tempoBpm: tempoBpm ? Number(tempoBpm) : null,
        durationSeconds: durationSeconds ? Number(durationSeconds) : null,
        key, mood, provider, providerModel, providerPrompt, licenseName, rightsHolder,
        usagePermission, status: assetStatus, mimeType, audioBlob: audioFile,
        artworkBlob: artworkFile,
      });
      setAudioFile(null); setArtworkFile(null); setAssetTitle(''); setVersionOfTrackId('');
      const audioInput = document.getElementById('music-library-audio') as HTMLInputElement | null;
      const artInput = document.getElementById('music-library-artwork') as HTMLInputElement | null;
      if (audioInput) audioInput.value = '';
      if (artInput) artInput.value = '';
      await refresh();
      setNotice(`Saved ${saved.kind} “${saved.title}” v${saved.version} locally.`);
    } catch (error) { setLoadError(errorText(error)); }
    finally { setSavingAsset(false); }
  }

  async function handlePersistentStorage() {
    const granted = await requestPersistentMusicStorage();
    setPersistentRequested(granted);
    setNotice(granted ? 'The browser granted persistent-storage protection for this site. Keep your own backups; this is not cloud sync.' : 'Persistent storage was not granted or is unavailable. Data may be evicted or cleared by browser settings.');
  }

  async function handleExportBackup() {
    setLoadError(null); setNotice(null); setBackupBusy(true);
    try {
      const backup = await exportMusicLibraryBackup();
      const url = URL.createObjectURL(backup);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `aetheris-music-library-${new Date().toISOString().slice(0, 10)}.zip`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setNotice(`Backup downloaded (${(backup.size / (1024 * 1024)).toFixed(1)} MiB). Store another copy outside this browser and device.`);
    } catch (error) { setLoadError(errorText(error)); }
    finally { setBackupBusy(false); }
  }

  async function handleRestoreBackup(file: File | undefined, input: HTMLInputElement) {
    if (!file) return;
    setLoadError(null); setNotice(null);
    if (!window.confirm('Restore this backup? It will replace every project, track, stem, version, playlist, and metadata record in this browser library. The current library will not be changed if backup validation fails.')) {
      input.value = '';
      return;
    }
    setBackupBusy(true);
    try {
      const restored = await restoreMusicLibraryBackup(file);
      await refresh();
      setNotice(`Restored ${restored.projects} projects, ${restored.tracks} tracks, and ${restored.playlists} playlists (${(restored.totalMediaBytes / (1024 * 1024)).toFixed(1)} MiB of media).`);
    } catch (error) { setLoadError(errorText(error)); }
    finally { setBackupBusy(false); input.value = ''; }
  }

  async function toggleFavorite(track: MusicTrack) {
    try { await updateMusicTrack(track.id, { favorite: !track.favorite }); await refresh(); }
    catch (error) { setLoadError(errorText(error)); }
  }

  async function changeTrackStatus(track: MusicTrack, status: MusicTrackStatus) {
    try { await updateMusicTrack(track.id, { status }); await refresh(); }
    catch (error) { setLoadError(errorText(error)); }
  }

  async function changeProjectStatus(project: MusicProject, status: MusicProjectStatus) {
    try { await updateMusicProjectStatus(project.id, status); await refresh(); }
    catch (error) { setLoadError(errorText(error)); }
  }

  async function addToPlaylist(track: MusicTrack, playlistId: string) {
    try { await addMusicTrackToPlaylist(playlistId, track.id); await refresh(); setNotice('Added track to the local playlist.'); }
    catch (error) { setLoadError(errorText(error)); }
  }

  async function removeTrack(track: MusicTrack) {
    const linkedStemCount = track.kind === 'master' ? tracks.filter((candidate) => candidate.parentTrackId === track.id).length : 0;
    const unlinkMessage = linkedStemCount ? ` ${linkedStemCount} linked stem${linkedStemCount === 1 ? '' : 's'} will be kept and unlinked.` : '';
    if (!window.confirm(`Delete “${track.title}” v${track.version} from this browser library?${unlinkMessage} This cannot be undone.`)) return;
    try { await deleteMusicTrack(track.id); await refresh(); setNotice('Local asset deleted.'); }
    catch (error) { setLoadError(errorText(error)); }
  }

  return (
    <section className="space-y-5" aria-labelledby="music-library-heading">
      <header className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-white/8 bg-[#111419]/90 p-5">
        <div>
          <div className="mb-2 flex items-center gap-2 text-amber-300"><HardDrive className="h-4 w-4" aria-hidden="true" /><span className="text-xs font-semibold uppercase tracking-[0.16em]">Device-local library</span></div>
          <h1 id="music-library-heading" className="text-2xl font-semibold tracking-tight">Music Library & Projects</h1>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-[#9AA4B2]">Projects, audio, artwork and metadata stay in IndexedDB in this browser profile. They survive server restarts, but this is not cloud storage or cross-device sync. Download a ZIP backup and keep it somewhere separate from this browser and device.</p>
          <p className="mt-2 max-w-3xl text-xs text-[#9AA4B2]">Browser storage estimate: {storageEstimate.usage !== null && storageEstimate.quota !== null ? `${formatBytes(storageEstimate.usage)} used of ${formatBytes(storageEstimate.quota)} available for this origin` : 'unavailable in this browser'}. This is advisory and not a guarantee of space reserved for Aetheris.</p>
          <p className="mt-2 max-w-3xl text-xs leading-relaxed text-amber-200/80">Backup limits: ZIP up to 200 MiB, 2,000 tracks, 256 MiB total media, 100 MiB per audio file, and 20 MiB per artwork image. Browser/device storage can be lower.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={backupBusy || loading} onClick={() => void handleExportBackup()} className="rounded-md border border-white/12 px-3 py-2 text-xs text-[#D1D5DB] hover:border-amber-400/40 disabled:opacity-50">{backupBusy ? 'Working…' : 'Download library backup'}</button>
          <label className="cursor-pointer rounded-md border border-white/12 px-3 py-2 text-xs text-[#D1D5DB] hover:border-amber-400/40">Restore backup<input className="sr-only" type="file" accept=".zip,application/zip" disabled={backupBusy || loading} onChange={(event) => void handleRestoreBackup(event.target.files?.[0], event.currentTarget)} /></label>
          <button type="button" onClick={() => void handlePersistentStorage()} className="rounded-md border border-white/12 px-3 py-2 text-xs text-[#D1D5DB] hover:border-amber-400/40">{persistentRequested ? 'Persistent storage granted' : 'Request persistent storage'}</button>
        </div>
      </header>

      {loadError && <div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{loadError}<button type="button" className="ml-3 underline" onClick={() => setLoadError(null)}>Dismiss</button></div>}
      {notice && <div role="status" className="rounded-md border border-emerald-500/25 bg-emerald-500/8 px-3 py-2 text-sm text-emerald-200">{notice}</div>}
      {loading ? <div className="rounded-xl border border-white/8 bg-[#111419]/90 p-6 text-sm text-[#9AA4B2]">Opening device-local music library…</div> : <>
        <div className="grid gap-4 xl:grid-cols-[0.8fr_1.2fr]">
          <section className="space-y-3 rounded-xl border border-white/8 bg-[#111419]/90 p-4" aria-labelledby="project-heading">
            <div className="flex items-center justify-between"><h2 id="project-heading" className="font-semibold">Production projects</h2><span className="text-xs text-[#87909C]">{projects.length}</span></div>
            <form onSubmit={(event) => void handleCreateProject(event)} className="space-y-3 rounded-lg border border-white/8 bg-[#0B0D11] p-3">
              <label><span className={LABEL_CLASS}>Project title</span><input className={FIELD_CLASS} required maxLength={120} value={projectTitle} onChange={(event) => setProjectTitle(event.target.value)} placeholder="e.g. Neon Afterglow EP" /></label>
              <label><span className={LABEL_CLASS}>Description</span><textarea className={`${FIELD_CLASS} min-h-16`} maxLength={2000} value={projectDescription} onChange={(event) => setProjectDescription(event.target.value)} /></label>
              <div className="grid grid-cols-2 gap-2"><label><span className={LABEL_CLASS}>Genre</span><input className={FIELD_CLASS} maxLength={80} value={projectGenre} onChange={(event) => setProjectGenre(event.target.value)} /></label><label><span className={LABEL_CLASS}>Stage</span><select className={FIELD_CLASS} value={projectStatus} onChange={(event) => setProjectStatus(event.target.value as MusicProjectStatus)}>{PROJECT_STATUSES.map((status) => <option key={status} value={status}>{humanize(status)}</option>)}</select></label></div>
              <button type="submit" className="inline-flex items-center gap-2 rounded-md bg-amber-500 px-3 py-2 text-xs font-semibold text-[#0A0C0F] hover:bg-amber-400"><Plus className="h-3.5 w-3.5" aria-hidden="true" />Create project</button>
            </form>
            {projects.length === 0 ? <p className="text-xs text-[#87909C]">Create a project to group masters, stems and revisions.</p> : <ul className="space-y-2">{projects.map((project) => <li key={project.id} className="rounded-lg border border-white/8 bg-[#0B0D11] p-3"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><div className="truncate text-sm font-medium">{project.title}</div><div className="mt-1 text-xs text-[#87909C]">{project.genre || 'Genre not set'} · {tracks.filter((track) => track.projectId === project.id).length} assets</div></div><select aria-label={`Stage for ${project.title}`} className="max-w-32 rounded border border-white/10 bg-[#111419] px-2 py-1 text-xs" value={project.status} onChange={(event) => void changeProjectStatus(project, event.target.value as MusicProjectStatus)}>{PROJECT_STATUSES.map((status) => <option key={status} value={status}>{humanize(status)}</option>)}</select></div>{project.description && <p className="mt-2 whitespace-pre-wrap text-xs text-[#9AA4B2]">{project.description}</p>}</li>)}</ul>}
          </section>

          <section className="space-y-3 rounded-xl border border-white/8 bg-[#111419]/90 p-4" aria-labelledby="save-asset-heading">
            <div className="flex items-center gap-2"><Upload className="h-4 w-4 text-amber-300" aria-hidden="true" /><h2 id="save-asset-heading" className="font-semibold">Import master, stem or revision</h2></div>
            <p className="text-xs leading-relaxed text-[#87909C]">Audio and artwork remain on this device. Audio files are limited to 100 MiB each; browser/device quota may be lower. ZIP backup restore replaces this browser library after all files and checksums validate. The permission fields record your own provenance; Aetheris does not verify rights or grant a license.</p>
            <form onSubmit={(event) => void handleSaveAsset(event)} className="grid gap-3 sm:grid-cols-2">
              <label><span className={LABEL_CLASS}>Audio file · MP3/WAV or other audio</span><input id="music-library-audio" className={`${FIELD_CLASS} file:mr-2 file:border-0 file:bg-transparent file:text-xs`} type="file" accept="audio/*,.mp3,.wav" required onChange={(event) => setAudioFile(event.target.files?.[0] ?? null)} /></label>
              <label><span className={LABEL_CLASS}>Artwork · optional image</span><input id="music-library-artwork" className={FIELD_CLASS} type="file" accept="image/*" onChange={(event) => setArtworkFile(event.target.files?.[0] ?? null)} /></label>
              <label><span className={LABEL_CLASS}>Track title</span><input className={FIELD_CLASS} required maxLength={120} value={assetTitle} onChange={(event) => setAssetTitle(event.target.value)} /></label>
              <label><span className={LABEL_CLASS}>Genre</span><input className={FIELD_CLASS} required maxLength={80} value={assetGenre} onChange={(event) => setAssetGenre(event.target.value)} /></label>
              <label><span className={LABEL_CLASS}>Project</span><select className={FIELD_CLASS} value={assetProjectId} onChange={(event) => setAssetProjectId(event.target.value)}><option value="">No project</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}</select></label>
              <label><span className={LABEL_CLASS}>Asset type</span><select className={FIELD_CLASS} value={assetKind} onChange={(event) => { setAssetKind(event.target.value as MusicAssetKind); setParentTrackId(''); setVersionOfTrackId(''); }}><option value="master">Master / track</option><option value="stem">Stem</option></select></label>
              {assetKind === 'stem' && <label><span className={LABEL_CLASS}>Stem parent track</span><select className={FIELD_CLASS} required value={parentTrackId} onChange={(event) => { setParentTrackId(event.target.value); setVersionOfTrackId(''); }}><option value="">Choose a master</option>{tracks.filter((track) => track.kind === 'master').map((track) => <option key={track.id} value={track.id}>{track.title} · v{track.version}</option>)}</select></label>}
              <label><span className={LABEL_CLASS}>Save as new version of (optional)</span><select className={FIELD_CLASS} value={versionOfTrackId} onChange={(event) => setVersionOfTrackId(event.target.value)}><option value="">Start a new version family</option>{tracks.filter((track) => track.kind === assetKind && (assetKind === 'master' || track.parentTrackId === parentTrackId)).map((track) => <option key={track.id} value={track.id}>{track.title} · v{track.version} ({humanize(track.kind)})</option>)}</select></label>
              <div className="grid grid-cols-2 gap-2"><label><span className={LABEL_CLASS}>Tempo · BPM</span><input className={FIELD_CLASS} type="number" min={40} max={220} value={tempoBpm} onChange={(event) => setTempoBpm(event.target.value)} /></label><label><span className={LABEL_CLASS}>Duration · sec</span><input className={FIELD_CLASS} type="number" min={0} max={3600} step="any" value={durationSeconds} onChange={(event) => setDurationSeconds(event.target.value)} /></label></div>
              <div className="grid grid-cols-2 gap-2"><label><span className={LABEL_CLASS}>Key</span><input className={FIELD_CLASS} maxLength={24} value={key} onChange={(event) => setKey(event.target.value)} /></label><label><span className={LABEL_CLASS}>Mood</span><input className={FIELD_CLASS} maxLength={160} value={mood} onChange={(event) => setMood(event.target.value)} /></label></div>
              <label><span className={LABEL_CLASS}>Provider / source</span><input className={FIELD_CLASS} maxLength={120} value={provider} onChange={(event) => setProvider(event.target.value)} /></label>
              <label><span className={LABEL_CLASS}>Provider model (if known)</span><input className={FIELD_CLASS} maxLength={120} value={providerModel} onChange={(event) => setProviderModel(event.target.value)} /></label>
              <label><span className={LABEL_CLASS}>License name / reference</span><input className={FIELD_CLASS} maxLength={200} value={licenseName} onChange={(event) => setLicenseName(event.target.value)} /></label>
              <label><span className={LABEL_CLASS}>Rights holder (as recorded)</span><input className={FIELD_CLASS} maxLength={160} value={rightsHolder} onChange={(event) => setRightsHolder(event.target.value)} /></label>
              <label><span className={LABEL_CLASS}>Usage permission</span><select className={FIELD_CLASS} value={usagePermission} onChange={(event) => setUsagePermission(event.target.value as MusicUsagePermission)}>{PERMISSIONS.map((permission) => <option key={permission} value={permission}>{humanize(permission)}</option>)}</select></label>
              <label><span className={LABEL_CLASS}>Production status</span><select className={FIELD_CLASS} value={assetStatus} onChange={(event) => setAssetStatus(event.target.value as MusicTrackStatus)}>{TRACK_STATUSES.map((status) => <option key={status} value={status}>{humanize(status)}</option>)}</select></label>
              <label className="sm:col-span-2"><span className={LABEL_CLASS}>Creative direction / source notes</span><textarea className={`${FIELD_CLASS} min-h-16`} maxLength={4000} value={providerPrompt} onChange={(event) => setProviderPrompt(event.target.value)} /></label>
              <button type="submit" disabled={savingAsset} className="inline-flex items-center justify-center gap-2 rounded-md bg-amber-500 px-3 py-2.5 text-sm font-semibold text-[#0A0C0F] hover:bg-amber-400 disabled:opacity-50 sm:col-span-2"><Archive className="h-4 w-4" aria-hidden="true" />{savingAsset ? 'Saving to device…' : 'Save asset locally'}</button>
            </form>
          </section>
        </div>

        <section className="space-y-4" aria-labelledby="assets-heading">
          <div className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><ListMusic className="h-4 w-4 text-amber-300" aria-hidden="true" /><h2 id="assets-heading" className="text-lg font-semibold">Tracks & assets</h2></div><p className="mt-1 text-xs text-[#87909C]">{filteredTracks.length} shown · {tracks.length} saved on this device</p></div>
            <div className="grid w-full gap-2 sm:grid-cols-2 lg:w-auto lg:grid-cols-4">
              <label className="relative"><span className="sr-only">Search library</span><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-[#87909C]" aria-hidden="true" /><input className={`${FIELD_CLASS} pl-9`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search tracks, projects, rights…" /></label>
              <select aria-label="Filter by status or favorite" className={FIELD_CLASS} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}><option value="all">All statuses</option><option value="favorites">Favorites</option>{TRACK_STATUSES.map((status) => <option key={status} value={status}>{humanize(status)}</option>)}</select>
              <select aria-label="Filter by project" className={FIELD_CLASS} value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)}><option value="all">All projects</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}</select>
              <select aria-label="Filter by playlist" className={FIELD_CLASS} value={playlistFilter} onChange={(event) => setPlaylistFilter(event.target.value)}><option value="all">All playlists</option>{playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.title}</option>)}</select>
            </div>
          </div>
          <form onSubmit={(event) => void handleCreatePlaylist(event)} className="flex flex-wrap gap-2"><label className="sr-only" htmlFor="new-library-playlist">New playlist name</label><input id="new-library-playlist" className={`${FIELD_CLASS} max-w-sm`} maxLength={120} required value={newPlaylistTitle} onChange={(event) => setNewPlaylistTitle(event.target.value)} placeholder="New local playlist name" /><button type="submit" className="rounded-md border border-white/12 px-3 py-2 text-xs text-[#D1D5DB] hover:border-amber-400/40">Create playlist</button></form>
          {filteredTracks.length === 0 ? <div className="rounded-xl border border-dashed border-white/12 p-8 text-center text-sm text-[#87909C]">No tracks match. Save a generated track from AI Creator or import an MP3/WAV above.</div> : <div className="grid gap-4 xl:grid-cols-2">{filteredTracks.map((track) => <MusicAssetCard key={track.id} track={track} versions={tracks.filter((candidate) => candidate.familyId === track.familyId).length} playlists={playlists} onFavorite={(selected) => void toggleFavorite(selected)} onStatus={(selected, status) => void changeTrackStatus(selected, status)} onDelete={(selected) => void removeTrack(selected)} onAddToPlaylist={(selected, playlistId) => void addToPlaylist(selected, playlistId)} />)}</div>}
        </section>
        <p className="text-xs leading-relaxed text-[#6E7781]">This library does not upload content, synchronize between devices, or establish copyright/license eligibility. IndexedDB storage can still be cleared by browser settings, device cleanup, private browsing, profile changes, or storage pressure. Keep original files and an independent backup.</p>
      </>}
    </section>
  );
}
