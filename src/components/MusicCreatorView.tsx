import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, Download, HardDrive, LoaderCircle, Music2, ShieldCheck, Sparkles } from 'lucide-react';
import { apiUrl } from '../lib/apiClient';
import { listMusicProjects, saveMusicProject, saveMusicTrack, type MusicProject } from '../lib/musicLibrary';
import { attachTrackToProduction, createProductionLink, saveProductionLink } from '../lib/productionWorkflowBridge';
import { buildGeneratedTrackLibraryInput, type CreatorGenerationSnapshot } from '../lib/creatorTrackMetadata';

interface ProviderStatus {
  provider: string;
  model: string;
  enabled: boolean;
  priceUsdPerTrack: number;
  outputFormats: string[];
  stemsAvailable: boolean;
  durationGuidance: string;
}

interface GeneratedTrack {
  type: 'audio-track';
  provider: string;
  model: string;
  title: string;
  mimeType: string;
  audioBase64: string;
  audioBytes: number;
  prompt: string;
  generatedText: string;
  requestedDurationSeconds: number;
  durationIsApproximate: boolean;
  priceUsd: number;
  stemsAvailable: boolean;
  generationInputs: CreatorGenerationSnapshot;
}

const FIELD_CLASS = 'w-full rounded-md border border-white/12 bg-[#0B0D11] px-3 py-2 text-sm text-[#F1F3F5] outline-none focus:border-amber-500/60';
const LABEL_CLASS = 'mb-1.5 block text-xs font-medium text-[#AEB6C2]';

export function MusicCreatorView({ onOpenProducer }: { onOpenProducer?: () => void }) {
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [title, setTitle] = useState('Neon Afterglow');
  const [genre, setGenre] = useState('Future Garage');
  const [tempoBpm, setTempoBpm] = useState(128);
  const [key, setKey] = useState('A minor');
  const [mood, setMood] = useState('nocturnal, hopeful, cinematic');
  const [durationSeconds, setDurationSeconds] = useState(120);
  const [creativeDirection, setCreativeDirection] = useState('Warm Rhodes chords, swung two-step drums, deep rounded sub bass, airy pads, and a memorable but understated hook. Build gradually, leave space between phrases, and finish with a soft resolved outro.');
  const [instrumentalOnly, setInstrumentalOnly] = useState(true);
  const [lyrics, setLyrics] = useState('');
  const [format, setFormat] = useState<'mp3' | 'wav'>('mp3');
  const [confirmPaidGeneration, setConfirmPaidGeneration] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [track, setTrack] = useState<GeneratedTrack | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [projects, setProjects] = useState<MusicProject[]>([]);
  const [saveProjectId, setSaveProjectId] = useState('');
  const [isSavingLocal, setIsSavingLocal] = useState(false);
  const [localSaveMessage, setLocalSaveMessage] = useState<string | null>(null);
  const [localSaveError, setLocalSaveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listMusicProjects().then((result) => {
      if (!cancelled) setProjects(result);
    }).catch(() => {
      if (!cancelled) setProjects([]);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/music/generation/status'))
      .then(async (response) => {
        if (!response.ok) throw new Error(`Provider status unavailable (${response.status}).`);
        return response.json() as Promise<ProviderStatus>;
      })
      .then((status) => {
        if (!cancelled) setProviderStatus(status);
      })
      .catch((caught) => {
        if (!cancelled) setStatusError(caught instanceof Error ? caught.message : 'Provider status unavailable.');
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!track) {
      setDownloadUrl(null);
      return;
    }
    let objectUrl: string | null = null;
    try {
      const binary = atob(track.audioBase64);
      const chunks: ArrayBuffer[] = [];
      const chunkSize = 64 * 1024;
      for (let offset = 0; offset < binary.length; offset += chunkSize) {
        const end = Math.min(offset + chunkSize, binary.length);
        const chunk = new ArrayBuffer(end - offset);
        const bytes = new Uint8Array(chunk);
        for (let i = offset; i < end; i += 1) bytes[i - offset] = binary.charCodeAt(i);
        chunks.push(chunk);
      }
      objectUrl = URL.createObjectURL(new Blob(chunks, { type: track.mimeType }));
      setDownloadUrl(objectUrl);
    } catch {
      setError('The generated audio could not be prepared for playback in this browser.');
    }
    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [track]);

  const canSubmit = useMemo(
    () => Boolean(providerStatus?.enabled && confirmPaidGeneration && !isGenerating),
    [providerStatus?.enabled, confirmPaidGeneration, isGenerating]
  );

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLocalSaveMessage(null);
    setLocalSaveError(null);
    setTrack(null);
    if (!confirmPaidGeneration) {
      setError('Confirm the exact per-track charge before starting generation.');
      return;
    }
    if (!providerStatus?.enabled) {
      setError('Full-song generation is disabled by the server. No provider request was made.');
      return;
    }
    setIsGenerating(true);
    try {
      const generationInputs: CreatorGenerationSnapshot = {
        title,
        genre,
        tempoBpm,
        key,
        mood,
        durationSeconds,
        creativeDirection,
        instrumentalOnly,
        lyrics: instrumentalOnly ? '' : lyrics.trim(),
        format,
      };
      const response = await fetch(apiUrl('/api/music/generate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: generationInputs.title,
          genre: generationInputs.genre,
          tempoBpm: generationInputs.tempoBpm,
          key: generationInputs.key,
          mood: generationInputs.mood,
          durationSeconds: generationInputs.durationSeconds,
          creativeDirection: generationInputs.creativeDirection,
          instrumentalOnly: generationInputs.instrumentalOnly,
          ...(
            generationInputs.instrumentalOnly || !generationInputs.lyrics
              ? {}
              : { lyrics: generationInputs.lyrics }
          ),
          format: generationInputs.format,
          confirmPaidGeneration,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `Generation request failed (${response.status}).`);
      if (result.type !== 'audio-track' || typeof result.audioBase64 !== 'string' || !result.audioBase64) {
        throw new Error('The server did not return generated audio. Text output is not treated as a track.');
      }
      setTrack({ ...(result as Omit<GeneratedTrack, 'generationInputs'>), generationInputs });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Music generation failed.');
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleSaveToLibrary() {
    if (!track) return;
    setIsSavingLocal(true);
    setLocalSaveError(null);
    setLocalSaveMessage(null);
    try {
      const binary = atob(track.audioBase64);
      const buffer = new ArrayBuffer(binary.length);
      const bytes = new Uint8Array(buffer);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      const audioBlob = new Blob([buffer], { type: track.mimeType });
      const saved = await saveMusicTrack(buildGeneratedTrackLibraryInput(
        track,
        audioBlob,
        saveProjectId || null,
        track.generationInputs
      ));
      setLocalSaveMessage(`Saved v${saved.version} to this browser's local library. No additional provider call was made.`);
    } catch (caught) {
      setLocalSaveError(caught instanceof Error ? caught.message : 'Could not save this audio to local browser storage.');
    } finally {
      setIsSavingLocal(false);
    }
  }

  async function handleStartProduction() {
    if (!track) return;
    setIsSavingLocal(true);
    setLocalSaveError(null);
    setLocalSaveMessage(null);
    try {
      const projectId = `production-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`;
      const project = await saveMusicProject({
        id: projectId,
        title: track.title,
        description: track.generationInputs.creativeDirection,
        genre: track.generationInputs.genre,
      });
      let link = createProductionLink(project.id, {
        title: project.title,
        genre: track.generationInputs.genre,
        mood: track.generationInputs.mood,
        targetBpm: track.generationInputs.tempoBpm,
        targetKey: track.generationInputs.key,
        durationSeconds: track.generationInputs.durationSeconds,
        vocalMode: track.generationInputs.instrumentalOnly ? 'instrumental' : 'vocal',
        creativeDirection: track.generationInputs.creativeDirection,
      });
      saveProductionLink(link);
      const binary = atob(track.audioBase64);
      const buffer = new ArrayBuffer(binary.length);
      const bytes = new Uint8Array(buffer);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      const audioBlob = new Blob([buffer], { type: track.mimeType });
      const saved = await saveMusicTrack(buildGeneratedTrackLibraryInput(
        track, audioBlob, project.id, track.generationInputs
      ));
      link = attachTrackToProduction(link, saved.id);
      saveProductionLink(link);
      setProjects((previous) => [project, ...previous.filter((item) => item.id !== project.id)]);
      setSaveProjectId(project.id);
      setLocalSaveMessage(`Production project created. Master v${saved.version} is saved in the Music Library and linked to the Producer workflow. Continue in the Producer tab; no additional provider call was made.`);
    } catch (caught) {
      setLocalSaveError(caught instanceof Error ? caught.message : 'Could not create the linked production project.');
    } finally {
      setIsSavingLocal(false);
    }
  }

  const estimate = providerStatus?.priceUsdPerTrack ?? 0.08;

  return (
    <section className="space-y-5" aria-labelledby="music-creator-heading">
      <header className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-white/8 bg-[#111419]/90 p-5">
        <div>
          <div className="mb-2 flex items-center gap-2 text-amber-300"><Music2 className="h-4 w-4" aria-hidden="true" /><span className="text-xs font-semibold uppercase tracking-[0.16em]">Music production</span></div>
          <h1 id="music-creator-heading" className="text-2xl font-semibold tracking-tight">AI Music Creator</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#9AA4B2]">Create a complete provider-generated song from musical direction. This is separate from Aetheris&apos;s existing procedural synth and AI patch workflows.</p>
        </div>
        <div className="rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2 text-xs text-[#B5BEC9]">
          <div className="font-medium text-[#F1F3F5]">{providerStatus?.provider ?? 'Google Lyria 3.5'}</div>
          <div className="mt-1">{providerStatus?.enabled ? 'Server generation enabled' : 'Provider generation disabled'}</div>
        </div>
      </header>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(300px,0.72fr)]">
        <form onSubmit={handleGenerate} className="space-y-5 rounded-xl border border-white/8 bg-[#111419]/90 p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="sm:col-span-2"><span className={LABEL_CLASS}>Production project for local save</span><select className={FIELD_CLASS} value={saveProjectId} onChange={(e) => setSaveProjectId(e.target.value)}><option value="">No project</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}</select></label>
            <label><span className={LABEL_CLASS}>Track title</span><input className={FIELD_CLASS} value={title} maxLength={100} required onChange={(e) => setTitle(e.target.value)} /></label>
            <label><span className={LABEL_CLASS}>Genre</span><input className={FIELD_CLASS} value={genre} maxLength={80} required onChange={(e) => setGenre(e.target.value)} placeholder="e.g. Future Garage" /></label>
            <label><span className={LABEL_CLASS}>Tempo · BPM</span><input className={FIELD_CLASS} type="number" min={40} max={220} step={1} value={tempoBpm} required onChange={(e) => setTempoBpm(Number(e.target.value))} /></label>
            <label><span className={LABEL_CLASS}>Key</span><input className={FIELD_CLASS} value={key} maxLength={24} required onChange={(e) => setKey(e.target.value)} placeholder="e.g. A minor" /></label>
            <label><span className={LABEL_CLASS}>Mood</span><input className={FIELD_CLASS} value={mood} maxLength={120} required onChange={(e) => setMood(e.target.value)} /></label>
            <label><span className={LABEL_CLASS}>Requested duration · approximate</span><select className={FIELD_CLASS} value={durationSeconds} onChange={(e) => setDurationSeconds(Number(e.target.value))}>{[30, 60, 90, 120, 150, 180].map((seconds) => <option key={seconds} value={seconds}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</option>)}</select></label>
          </div>

          <label className="block"><span className={LABEL_CLASS}>Creative direction and arrangement</span><textarea className={`${FIELD_CLASS} min-h-32 resize-y`} value={creativeDirection} maxLength={1000} required onChange={(e) => setCreativeDirection(e.target.value)} /></label>

          <div className="grid gap-4 sm:grid-cols-2">
            <label><span className={LABEL_CLASS}>Delivery format</span><select className={FIELD_CLASS} value={format} onChange={(e) => setFormat(e.target.value as 'mp3' | 'wav')}><option value="mp3">MP3</option><option value="wav">WAV</option></select></label>
            <label className="flex items-end gap-2 rounded-md border border-white/8 bg-[#0B0D11] px-3 py-2.5 text-sm text-[#D1D5DB]"><input type="checkbox" checked={instrumentalOnly} onChange={(e) => setInstrumentalOnly(e.target.checked)} className="accent-amber-500" /><span>Instrumental only · no vocals</span></label>
          </div>

          {!instrumentalOnly && <label className="block"><span className={LABEL_CLASS}>Optional custom lyrics</span><textarea className={`${FIELD_CLASS} min-h-28 resize-y`} value={lyrics} maxLength={2000} onChange={(e) => setLyrics(e.target.value)} placeholder="Optional. Leave blank to ask the provider for original sung lyrics." /></label>}

          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs leading-relaxed text-amber-100/90">
            <div className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" /><p><strong>Paid provider call:</strong> Google lists Lyria 3.5 full-song generation at ${estimate.toFixed(2)} per track. A successful request may incur this charge. Duration is approximate. One call is made; automatic paid retries/fallbacks are not used.</p></div>
          </div>

          <label className="flex items-start gap-2 text-xs leading-relaxed text-[#D1D5DB]"><input type="checkbox" checked={confirmPaidGeneration} onChange={(e) => setConfirmPaidGeneration(e.target.checked)} className="mt-0.5 accent-amber-500" /><span>{`I approve one paid request for this track at ${estimate.toFixed(2)} USD per song.`}</span></label>

          {statusError && <div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{statusError}</div>}
          {error && <div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</div>}

          <button type="submit" disabled={!canSubmit} className="inline-flex items-center gap-2 rounded-md bg-amber-500 px-4 py-2.5 text-sm font-semibold text-[#0A0C0F] transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-[#3A3D41] disabled:text-[#9299A3]">
            {isGenerating ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
            {isGenerating ? 'Generating full song…' : 'Generate track'}
          </button>
          {!providerStatus?.enabled && <p className="text-xs text-[#87909C]">The UI is ready, but the server gate is off. Enabling the provider requires an owner-controlled server configuration change and a server-side Gemini key; no generation request will be sent while disabled.</p>}
        </form>

        <aside className="space-y-4 rounded-xl border border-white/8 bg-[#111419]/90 p-5" aria-label="Generated track and provider capabilities">
          <div className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" /><h2 className="font-semibold">Output and capabilities</h2></div>
          {track && downloadUrl ? (
            <div className="space-y-4 rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-4">
              <div><div className="font-semibold">{track.title}</div><div className="mt-1 text-xs text-[#9AA4B2]">Audio generated by {track.provider} · {track.mimeType} · {Math.ceil(track.audioBytes / 1024 / 1024)} MiB</div></div>
              <audio controls preload="metadata" className="w-full" src={downloadUrl}>Your browser does not support audio playback.</audio>
              <a href={downloadUrl} download={`${track.title.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'aetheris-track'}.${format}`} className="inline-flex items-center gap-2 rounded-md border border-white/12 bg-[#0B0D11] px-3 py-2 text-sm text-[#F1F3F5] hover:border-amber-400/40"><Download className="h-4 w-4" aria-hidden="true" />Download {format.toUpperCase()}</a>
              <button type="button" disabled={isSavingLocal} onClick={() => void handleSaveToLibrary()} className="inline-flex items-center gap-2 rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100 hover:bg-amber-500/20 disabled:opacity-50"><HardDrive className="h-4 w-4" aria-hidden="true" />{isSavingLocal ? 'Saving locally…' : 'Save to this device’s Library'}</button>
              <button type="button" disabled={isSavingLocal} onClick={() => void handleStartProduction()} className="inline-flex items-center gap-2 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-100 hover:bg-emerald-500/20 disabled:opacity-50">{isSavingLocal ? 'Building project…' : 'Start production + save master'}</button>
              {localSaveMessage && <div role="status" className="text-xs text-emerald-300">{localSaveMessage}</div>}
              {localSaveMessage?.startsWith('Production project created') && onOpenProducer && <button type="button" onClick={onOpenProducer} className="rounded-md border border-white/15 px-3 py-2 text-xs text-white hover:border-amber-400/40">Open Producer workspace</button>}
              {localSaveError && <div role="alert" className="text-xs text-red-300">{localSaveError}</div>}
              {track.generatedText && <div className="rounded-md border border-white/8 bg-[#0B0D11] p-3"><div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[#9AA4B2]">Provider text output · lyrics/structure, not audio</div><pre className="max-h-56 overflow-auto whitespace-pre-wrap text-xs leading-relaxed text-[#C7CED8]">{track.generatedText}</pre></div>}
            </div>
          ) : <div className="rounded-lg border border-dashed border-white/12 p-4 text-sm text-[#87909C]">Your generated master and provider text output will appear here. This page does not invent a text-only result if audio is absent.</div>}
          <ul className="space-y-2 text-sm leading-relaxed text-[#AEB6C2]">
            <li>• Full-song model: Lyria 3.5; requested MP3 or WAV.</li>
            <li>• Generated audio and any text/lyrics are returned as separately typed fields.</li>
            <li>• One stereo master only. Isolated stems are not documented or offered by this provider adapter.</li>
            <li>• The requested duration guides the prompt; it is not an exact-length guarantee.</li>
            <li>• No MIDI-file export, provider fallback, or cloud library is implied by this feature.</li>
          </ul>
          <div className="border-t border-white/8 pt-3 text-xs text-[#6E7781]">Aetheris procedural synth, live broadcast, DJ and patch-orchestration features remain available in their existing workspaces.</div>
        </aside>
      </div>
    </section>
  );
}
