import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { advanceProducerStage, completeProducerProject, recordProducerDecision } from '../lib/producerWorkflow';
import { analyzeAudioBlob, type AudioAnalysis } from '../lib/audioAnalysis';
import { EQUALIZER_BANDS, EQUALIZER_PRESETS, processAudioBlob } from '../lib/audioProcessing';
import { renderCrossfadeBlob } from '../lib/audioCrossfade';
import { masterAudioBlobToRmsTarget } from '../lib/audioMastering';
import { planAutomaticDjQueue } from '../lib/automaticDjQueue';
import { LocalDjPlaybackEngine, type LocalDjPlaybackSnapshot } from '../lib/localDjPlayback';
import { AutomaticBroadcastQueueController, BroadcastQueueReplenisher, type AutomaticBroadcastQueueStatus } from '../lib/radioQueueReplenishment';
import { PRODUCER_QUALITY_GATES, evaluateProducerGate, type ProducerGateEvidence } from '../lib/producerQualityGates';
import { createProductionLink, loadProductionLink, saveProductionLink, type ProductionLink } from '../lib/productionWorkflowBridge';
import { listMusicProjects, listMusicTracks, updateMusicTrack, type MusicProject, type MusicTrack } from '../lib/musicLibrary';

const stages = ['concept','composition','arrangement','sound_design','mix','master','ready'];
const panel = 'rounded-xl border border-white/10 bg-[#11161D]/95 p-4 sm:p-5';
const button = 'rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs font-semibold text-amber-200 disabled:opacity-40';

export function ProductionWorkspace() {
  const [projects,setProjects] = useState<MusicProject[]>([]);
  const [tracks,setTracks] = useState<MusicTrack[]>([]);
  const [selectedId,setSelectedId] = useState('');
  const [link,setLink] = useState<ProductionLink|null>(null);
  const [evidence,setEvidence] = useState<Record<string,ProducerGateEvidence[]>>({});
  const [notice,setNotice] = useState('Loading local production library…');
  const [busy,setBusy] = useState(false);
  const [audioUrls,setAudioUrls] = useState<Record<string,string>>({});
  const [analysis,setAnalysis] = useState<Record<string,AudioAnalysis>>({});
  const [analyzingId,setAnalyzingId] = useState('');
  const [decisionNote,setDecisionNote] = useState('');
  const [gainDb,setGainDb] = useState(0);
  const [fadeInSeconds,setFadeInSeconds] = useState(0);
  const [fadeOutSeconds,setFadeOutSeconds] = useState(0);
  const [processingId,setProcessingId] = useState('');
  const [masteringId,setMasteringId] = useState('');
  const [compressorThresholdDb,setCompressorThresholdDb] = useState(-24);
  const [compressorRatio,setCompressorRatio] = useState(2.5);
  const [eqGains,setEqGains] = useState<number[]>([...EQUALIZER_PRESETS.Flat]);
  const [eqPreset,setEqPreset] = useState('Flat');
  const [crossfadeFirstId,setCrossfadeFirstId] = useState('');
  const [crossfadeSecondId,setCrossfadeSecondId] = useState('');
  const [crossfadeOverlap,setCrossfadeOverlap] = useState(5);
  const [matchDjLevels,setMatchDjLevels] = useState(true);
  const [crossfadeBusy,setCrossfadeBusy] = useState(false);
  const [djEnergyByTrack,setDjEnergyByTrack] = useState<Record<string,number>>({});
  const [djTargetEnergy,setDjTargetEnergy] = useState(0.55);
  const [djMasterVolume,setDjMasterVolume] = useState(0.8);
  const djPlayerRef = useRef<LocalDjPlaybackEngine|null>(null);
  const autoQueueControllerRef = useRef<AutomaticBroadcastQueueController|null>(null);
  const [autoQueueEnabled,setAutoQueueEnabled] = useState(false);
  const [djReplenishmentGenre,setDjReplenishmentGenre] = useState('');
  const [autoQueueStatus,setAutoQueueStatus] = useState<AutomaticBroadcastQueueStatus>({state:'idle',appendedCount:0,message:'Automatic queue is off.'});
  const [djPlayback,setDjPlayback] = useState<LocalDjPlaybackSnapshot>({status:'idle',currentTrackId:null,currentTrackTitle:null,positionSeconds:0,durationSeconds:0,trackIndex:0,trackCount:0,message:'Ready to play local library tracks.'});

  const refresh = useCallback(async () => {
    const [nextProjects,nextTracks] = await Promise.all([listMusicProjects(),listMusicTracks()]);
    setProjects(nextProjects); setTracks(nextTracks);
    if (!selectedId && nextProjects[0]) setSelectedId(nextProjects[0].id);
  }, [selectedId]);

  useEffect(() => { void refresh().catch((error) => setNotice(error instanceof Error ? error.message : 'Could not load the local library.')); }, [refresh]);

  useEffect(() => {
    if (!selectedId) { setLink(null); return; }
    try { const loaded = loadProductionLink(selectedId); setLink(loaded); setEvidence(loaded?.evidence ?? {}); }
    catch (error) { setLink(null); setNotice(error instanceof Error ? error.message : 'Production data unavailable.'); }
  }, [selectedId]);

  const project = projects.find((item) => item.id === selectedId) ?? null;
  const projectTracks = useMemo(() => tracks.filter((track) => track.projectId === selectedId), [tracks,selectedId]);
  const availableDjGenres = useMemo(() => [...new Set(projectTracks.map((track)=>track.genre.trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b)), [projectTracks]);
  useEffect(() => { if (djReplenishmentGenre && !availableDjGenres.includes(djReplenishmentGenre)) setDjReplenishmentGenre(''); }, [availableDjGenres,djReplenishmentGenre]);
  const automaticQueue = useMemo(() => planAutomaticDjQueue(projectTracks.map((track) => ({
    id: track.id, title: track.title, tempoBpm: track.tempoBpm, key: track.key,
    energy: djEnergyByTrack[track.id] ?? null, durationSeconds: track.durationSeconds, genre: track.genre,
  })), { targetEnergy: djTargetEnergy, maxTracks: 30, maxOverlapSeconds: 8 }), [projectTracks,djEnergyByTrack,djTargetEnergy]);

  const startLocalDjPlayback = async () => {
    const queue = automaticQueue.slice(0,8).map((entry)=>projectTracks.find((track)=>track.id===entry.track.id)).filter((track): track is MusicTrack => Boolean(track));
    if (!queue.length) { setNotice('There are no playable saved tracks in this project.'); return; }
    if (automaticQueue.length > 8) setNotice('Mobile playback is limited to the first eight tracks in this queue.');
    autoQueueControllerRef.current?.dispose();
    autoQueueControllerRef.current = null;
    const player = djPlayerRef.current ?? new LocalDjPlaybackEngine(setDjPlayback);
    djPlayerRef.current = player;
    try {
      await player.start(queue.map((track)=>({id:track.id,title:track.title,audioBlob:track.audioBlob})),Math.min(8,crossfadeOverlap),matchDjLevels);
      if (autoQueueEnabled) {
        const replenisher = new BroadcastQueueReplenisher({genre: djReplenishmentGenre || undefined});
        autoQueueControllerRef.current = new AutomaticBroadcastQueueController(player, replenisher, {
          lowWaterMark: 2, targetQueueSize: 8, overlapSeconds: Math.min(8,crossfadeOverlap), matchLevels: matchDjLevels,
          onStatus: setAutoQueueStatus,
        });
      } else {
        setAutoQueueStatus({state:'idle',appendedCount:0,message:'Automatic queue is off. Playback will finish after the prepared queue.'});
      }
      player.setMasterVolume(djMasterVolume);
      setNotice('Local DJ playback started. This is device-local listening, not a live broadcast.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not start local DJ playback.');
    }
  };

  const pauseLocalDjPlayback = async () => {
    try { await djPlayerRef.current?.pause(); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Could not pause playback.'); }
  };

  const resumeLocalDjPlayback = async () => {
    try { await djPlayerRef.current?.resume(); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Could not resume playback.'); }
  };

  const stopLocalDjPlayback = async () => {
    autoQueueControllerRef.current?.dispose();
    autoQueueControllerRef.current = null;
    try { await djPlayerRef.current?.stop(); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Could not stop playback cleanly.'); }
  };

  useEffect(() => () => { autoQueueControllerRef.current?.dispose(); void djPlayerRef.current?.stop(); }, []);
  useEffect(() => { if (djPlayback.status === 'ended' || djPlayback.status === 'error') { autoQueueControllerRef.current?.dispose(); autoQueueControllerRef.current = null; } }, [djPlayback.status]);
  useEffect(() => { autoQueueControllerRef.current?.dispose(); autoQueueControllerRef.current = null; if (djPlayerRef.current) void djPlayerRef.current.stop(); }, [selectedId]);

  const startWorkflow = () => {
    if (!project) return;
    try {
      const next = loadProductionLink(project.id) ?? createProductionLink(project.id, {
        title: project.title,
        genre: project.genre || 'Electronic',
        mood: 'To be reviewed',
        vocalMode: 'undecided',
        creativeDirection: project.description || 'Production direction to be defined.',
      });
      next.trackIds = [...new Set([...next.trackIds, ...projectTracks.map((track) => track.id)])];
      saveProductionLink(next); setLink(next); setNotice('Producer workflow linked to this Music Library project.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not start production workflow.'); }
  };

  const advance = () => {
    if (!link) return;
    const gateId = link.producer.stage;
    if (gateId !== 'concept' && gateId !== 'ready') {
      const gate = evaluateProducerGate(gateId as (typeof PRODUCER_QUALITY_GATES)[number]['id'], evidence[gateId] ?? []);
      if (!gate.passed) { setNotice('Complete and verify all required evidence before advancing.'); return; }
    }
    try {
      const producer = advanceProducerStage(link.producer, link.producer.revision, Date.now());
      const next = { ...link, producer };
      saveProductionLink(next); setLink(next); setNotice('Production stage saved locally.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not advance production.'); }
  };

  const toggleEvidence = (gateId: string, evidenceId: string, checked: boolean) => {
    const nextItems = (evidence[gateId] ?? []).filter((item) => item.id !== evidenceId);
    if (checked) nextItems.push({ id: evidenceId, note: 'Reviewed and verified by user in the production workspace.', verifiedByUser: true });
    const updated = { ...evidence, [gateId]: nextItems };
    setEvidence(updated);
    if (link) {
      const updatedLink = { ...link, evidence: updated };
      try { saveProductionLink(updatedLink); setLink(updatedLink); }
      catch (error) { setNotice(error instanceof Error ? error.message : 'Could not save evidence.'); }
    }
  };

  const createProcessedRevision = async (track: MusicTrack) => {
    if (!track.projectId) { setNotice('This asset is not attached to a production project.'); return; }
    setProcessingId(track.id);
    setNotice('Processing a new audio revision locally. The original will remain unchanged…');
    try {
      const audioBlob = await processAudioBlob(track.audioBlob, { gainDb, fadeInSeconds, fadeOutSeconds, equalizerDb: eqGains });
      const saved = await import('../lib/musicLibrary').then(({ saveMusicTrack }) => saveMusicTrack({
        projectId: track.projectId,
        versionOfTrackId: track.id,
        parentTrackId: track.parentTrackId,
        kind: track.kind,
        title: track.title,
        genre: track.genre,
        tempoBpm: track.tempoBpm,
        durationSeconds: track.durationSeconds,
        key: track.key,
        mood: track.mood,
        provider: 'Aetheris local audio processor',
        providerModel: 'PCM16 WAV processor',
        providerPrompt: `10-band EQ ${eqGains.join(',')} dB; gain ${gainDb} dB; fade-in ${fadeInSeconds}s; fade-out ${fadeOutSeconds}s; source ${track.id} v${track.version}`,
        licenseName: track.licenseName,
        rightsHolder: track.rightsHolder,
        usagePermission: track.usagePermission,
        status: 'draft',
        mimeType: 'audio/wav',
        audioBlob,
        artworkBlob: track.artworkBlob,
        generatedText: track.generatedText,
      }));
      if (link) {
        const next = { ...link, trackIds: [...new Set([...link.trackIds, saved.id])] };
        saveProductionLink(next);
        setLink(next);
      }
      await refresh();
      setNotice(`Created non-destructive WAV revision v${saved.version}. Original ${track.id} remains in the Library.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create processed revision.');
    } finally { setProcessingId(''); }
  };

  const createRmsMasteredRevision = async (track: MusicTrack) => {
    if (!track.projectId || track.kind !== 'master') { setNotice('Choose a master asset attached to this production project.'); return; }
    setMasteringId(track.id);
    setNotice('Measuring and RMS-normalising a new master revision locally. The original will remain unchanged…');
    try {
      const mastered = await masterAudioBlobToRmsTarget(track.audioBlob,{targetRmsDbfs:-18,peakCeilingDbfs:-1,maxGainDb:12,compressor:{thresholdDb:compressorThresholdDb,ratio:compressorRatio,attackMs:10,releaseMs:120,kneeDb:6,makeupGainDb:0}});
      const durationSeconds = mastered.result.analysisAfter.frameCount / mastered.result.analysisAfter.sampleRate;
      const saved = await import('../lib/musicLibrary').then(({ saveMusicTrack }) => saveMusicTrack({
        projectId: track.projectId,
        versionOfTrackId: track.id,
        parentTrackId: track.parentTrackId,
        kind: 'master',
        title: track.title,
        genre: track.genre,
        tempoBpm: track.tempoBpm,
        durationSeconds,
        key: track.key,
        mood: track.mood,
        provider: 'Aetheris local mastering processor',
        providerModel: 'RMS target normalisation, soft-knee compressor and sample-peak ceiling',
        providerPrompt: `RMS target -18 dBFS; soft-knee linked stereo compressor threshold ${compressorThresholdDb} dB, ratio ${compressorRatio}:1, attack 10 ms, release 120 ms, knee 6 dB; sample peak ceiling -1 dBFS; applied gain ${mastered.result.appliedGainDb.toFixed(2)} dB; before RMS ${mastered.result.analysisBefore.rmsDbfs.toFixed(2)} dBFS; after RMS ${mastered.result.analysisAfter.rmsDbfs.toFixed(2)} dBFS; after sample peak ${mastered.result.analysisAfter.samplePeakDbfs.toFixed(2)} dBFS; peakLimited ${mastered.result.peakLimited}; compressorMaxGR ${mastered.result.compressor?.maximumGainReductionDb.toFixed(2) ?? 'not applied'} dB; compressorAvgGR ${mastered.result.compressor?.averageGainReductionDb.toFixed(2) ?? 'not applied'} dB; source ${track.id} v${track.version}`,
        licenseName: track.licenseName,
        rightsHolder: track.rightsHolder,
        usagePermission: track.usagePermission,
        status: 'draft',
        mimeType: 'audio/wav',
        audioBlob: mastered.blob,
        artworkBlob: track.artworkBlob,
        generatedText: track.generatedText,
      }));
      if (link) {
        const next = { ...link, trackIds: [...new Set([...link.trackIds, saved.id])] };
        saveProductionLink(next);
        setLink(next);
      }
      await refresh();
      setNotice(`Created RMS-mastered draft v${saved.version}. Applied ${mastered.result.appliedGainDb.toFixed(2)} dB; compressor max reduction ${mastered.result.compressor?.maximumGainReductionDb.toFixed(2) ?? '0.00'} dB; output peak ${mastered.result.analysisAfter.samplePeakDbfs.toFixed(2)} dBFS${mastered.result.peakLimited?' (peak ceiling limited the target gain)':''}. Original remains unchanged.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create RMS-mastered revision.');
    } finally { setMasteringId(''); }
  };

  const createDjCrossfade = async () => {
    const first = projectTracks.find((track) => track.id === crossfadeFirstId);
    const second = projectTracks.find((track) => track.id === crossfadeSecondId);
    if (!first || !second || first.id === second.id || !first.projectId || first.projectId !== second.projectId) {
      setNotice('Choose two different audio tracks from this production project.');
      return;
    }
    setCrossfadeBusy(true);
    setNotice('Rendering an equal-power DJ transition locally. Your source tracks will remain unchanged…');
    try {
      const audioBlob = await renderCrossfadeBlob(first.audioBlob, second.audioBlob, { overlapSeconds: crossfadeOverlap, matchLevels: matchDjLevels });
      const estimatedDuration = first.durationSeconds !== null && second.durationSeconds !== null
        ? Math.max(0, first.durationSeconds + second.durationSeconds - crossfadeOverlap)
        : undefined;
      const saved = await import('../lib/musicLibrary').then(({ saveMusicTrack }) => saveMusicTrack({
        projectId: first.projectId,
        title: `${first.title} → ${second.title} DJ Mix`.slice(0, 120),
        genre: first.genre,
        tempoBpm: first.tempoBpm,
        durationSeconds: estimatedDuration,
        key: first.key,
        mood: 'DJ crossfade mix',
        provider: 'Aetheris local DJ renderer',
        providerModel: 'Equal-power cosine/sine crossfade',
        providerPrompt: `Rendered from source tracks ${first.id} v${first.version} then ${second.id} v${second.version}; overlap ${crossfadeOverlap}s; RMS level matching ${matchDjLevels ? 'enabled (target -18 dBFS, gain bounded -12 to +6 dB with 0.95 peak ceiling)' : 'disabled'}; sources preserved; rights and broadcast permission not independently verified.`,
        licenseName: '',
        rightsHolder: '',
        usagePermission: 'unknown',
        status: 'draft',
        mimeType: 'audio/wav',
        audioBlob,
        artworkBlob: first.artworkBlob,
        generatedText: '',
      }));
      if (link) {
        const next = { ...link, trackIds: [...new Set([...link.trackIds, saved.id])] };
        saveProductionLink(next);
        setLink(next);
      }
      await refresh();
      setNotice(`Rendered and saved “${saved.title}” as a new ${Math.ceil(saved.audioBytes / 1024)} KiB WAV. Source tracks were not modified; review rights before broadcast.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not render this DJ transition.');
    } finally {
      setCrossfadeBusy(false);
    }
  };

  const analyzeTrack = async (track: MusicTrack) => {
    setAnalyzingId(track.id);
    setNotice('Decoding and analysing the saved audio locally…');
    try {
      const result = await analyzeAudioBlob(track.audioBlob, track.durationSeconds);
      setAnalysis((previous) => ({ ...previous, [track.id]: result }));
      setNotice('Audio analysis complete. Original library audio was not changed.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Audio analysis failed in this browser.');
    } finally {
      setAnalyzingId('');
    }
  };

  const completeWorkflow = () => {
    if (!link) return;
    try {
      const producer = completeProducerProject(link.producer, link.producer.revision, Date.now());
      const next = { ...link, producer };
      saveProductionLink(next);
      setLink(next);
      setNotice('Production project marked complete. The saved master remains in the Music Library.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not complete production.'); }
  };

  const saveDecision = () => {
    if (!link || !decisionNote.trim()) return;
    try {
      const producer = recordProducerDecision(link.producer, link.producer.revision, {
        id: globalThis.crypto?.randomUUID?.() ?? `decision-${Date.now()}`,
        stage: link.producer.stage,
        note: decisionNote.trim(),
        createdAt: Date.now(),
      });
      const next = { ...link, producer };
      saveProductionLink(next);
      setLink(next);
      setDecisionNote('');
      setNotice('Producer decision saved against the current stage.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not save producer decision.'); }
  };

  const markTrack = async (trackId: string, status: MusicTrack['status']) => {
    setBusy(true);
    try { await updateMusicTrack(trackId,{status}); await refresh(); setNotice('Library track status updated.'); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Track update failed.'); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    const next: Record<string,string> = {};
    for (const track of projectTracks) next[track.id] = URL.createObjectURL(track.audioBlob);
    setAudioUrls(next);
    return () => Object.values(next).forEach((url) => URL.revokeObjectURL(url));
  }, [projectTracks]);

  const gate = link && link.producer.stage !== 'concept' && link.producer.stage !== 'ready'
    ? PRODUCER_QUALITY_GATES.find((item) => item.id === link.producer.stage)
    : null;

  return <section className="space-y-5">
    <header className="rounded-xl border border-white/8 bg-[#111419]/90 p-5">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-amber-300">Aetheris integrated production</p>
      <h1 className="mt-1 text-2xl font-semibold text-white">Producer Workflow</h1>
      <p className="mt-2 text-sm text-[#9AA4B2]">Music Creator masters, producer stage gates and Music Library assets are linked by one local project ID.</p>
    </header>
    <section className={panel}>
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 text-xs text-[#AEB6C2]">Music Library project
          <select className="mt-1 w-full rounded-md border border-white/12 bg-[#0B0D11] px-3 py-2 text-sm text-white" value={selectedId} onChange={(event)=>setSelectedId(event.target.value)}>
            <option value="">Choose a project</option>{projects.map((item)=><option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        <button className={button} type="button" disabled={!project} onClick={startWorkflow}>{link?'Reload linked workflow':'Start producer workflow'}</button>
        <button className={button} type="button" onClick={()=>void refresh().catch((error)=>setNotice(String(error)))}>Refresh library</button>
      </div>
      {notice && <p role="status" aria-live="polite" className="mt-3 text-xs text-[#AAB4C0]">{notice}</p>}
    </section>
    {project && <section className={panel}>
      <h2 className="text-lg font-semibold text-white">{project.title}</h2>
      <p className="mt-1 text-xs text-[#9AA4B2]">{project.genre} · {projectTracks.length} linked audio asset(s) · {project.status}</p>
      {link ? <>
        <div className="mt-4 flex flex-wrap gap-1.5">{stages.map((stage,index)=><span key={stage} className={'rounded px-2 py-1 text-[10px] '+(index<=stages.indexOf(link.producer.stage)?'bg-amber-400/15 text-amber-200':'bg-white/5 text-[#687482]')}>{stage.replace('_',' ')}</span>)}</div>
        <p className="mt-3 text-sm text-white">Current stage: <strong className="text-amber-200">{link.producer.stage.replace('_',' ')}</strong> · revision {link.producer.revision}</p>
        {gate && <div className="mt-4 space-y-2"><h3 className="text-sm font-semibold text-white">{gate.label} evidence gate</h3>{gate.requiredEvidence.map((id)=><label key={id} className="flex items-center gap-2 text-xs text-[#C0C8D1]"><input type="checkbox" checked={(evidence[gate.id]??[]).some((item)=>item.id===id)} onChange={(event)=>toggleEvidence(gate.id,id,event.target.checked)} className="accent-amber-400"/>{id.replaceAll('-',' ')}</label>)}</div>}
        <div className="mt-4 space-y-2">
          <h3 className="text-sm font-semibold text-white">Producer stage notes and decisions</h3>
          <textarea value={decisionNote} onChange={(event)=>setDecisionNote(event.target.value)} maxLength={2000} rows={3} placeholder="Record an arrangement choice, mix revision, sound-design decision or review note…" className="w-full rounded-md border border-white/10 bg-[#0B0D11] p-3 text-sm text-white" />
          <button type="button" className={button} disabled={!decisionNote.trim()||link.producer.status!=='active'} onClick={saveDecision}>Save decision to this stage</button>
          <div className="space-y-2">{link.producer.decisions.filter((item)=>item.stage===link.producer.stage).map((item)=><article key={item.id} className="rounded-md border border-white/10 p-3"><p className="text-xs text-[#D4DCE5]">{item.note}</p><p className="mt-1 text-[10px] text-[#778493]">{new Date(item.createdAt).toLocaleString()}</p></article>)}</div>
        </div>
        <button type="button" className={button+' mt-4'} disabled={link.producer.stage==='ready'||link.producer.status!=='active'} onClick={advance}>Advance production stage</button>
        {link.producer.stage==='ready' && <button type="button" className={button+' mt-4 ml-2'} disabled={link.producer.status!=='active'} onClick={completeWorkflow}>Complete production project</button>}
        {link.producer.status==='complete' && <p className="mt-3 text-xs text-emerald-300">Production complete · revision {link.producer.revision}</p>}
        <p className="mt-2 text-[11px] text-[#778493]">Evidence checkboxes are user attestations, not automatic audio-quality measurements. Producer state is stored in this browser; audio bytes remain in IndexedDB.</p>
      </> : <p className="mt-3 text-sm text-[#AAB4C0]">Start the workflow to attach production stages to this library project.</p>}
    </section>}
    <section className={panel}>
      <h2 className="text-lg font-semibold text-white">Linked Music Library assets</h2>
      <div className="mt-3 rounded-lg border border-white/10 bg-black/20 p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h3 className="text-sm font-semibold text-white">10-band graphic equalizer</h3><p className="text-[11px] text-[#84909E]">Ten peaking-filter bands · ±12 dB · processed into a new WAV revision</p></div>
          <select aria-label="Equalizer preset" value={eqPreset} onChange={(event)=>{setEqPreset(event.target.value);setEqGains([...(EQUALIZER_PRESETS[event.target.value]??EQUALIZER_PRESETS.Flat)]);}} className="rounded-md border border-white/10 bg-[#0B0D11] px-3 py-2 text-xs text-white">
            <option value="Custom" disabled>Custom</option>{Object.keys(EQUALIZER_PRESETS).map((name)=><option key={name} value={name}>{name}</option>)}
          </select>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-5">
          {EQUALIZER_BANDS.map((band,index)=><label key={band.frequency} className="text-center text-[11px] text-[#B7C1CC]">
            <span className="block font-semibold">{band.label}</span>
            <input aria-label={`EQ ${band.label}`} type="range" min="-12" max="12" step="0.5" value={eqGains[index]} onChange={(event)=>{const next=[...eqGains];next[index]=Number(event.target.value);setEqGains(next);setEqPreset('Custom');}} className="mt-2 w-full accent-amber-400"/>
            <span className="block tabular-nums">{eqGains[index]>0?'+':''}{eqGains[index].toFixed(1)} dB</span>
          </label>)}
        </div>
        <button type="button" className={button+' mt-3'} onClick={()=>{setEqGains([...EQUALIZER_PRESETS.Flat]);setEqPreset('Flat');}}>Reset EQ</button>
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 rounded-lg border border-white/10 bg-black/20 p-3 sm:grid-cols-3">
        <label className="text-xs text-[#B7C1CC]">Gain (dB)
          <input type="number" min="-24" max="12" step="0.5" value={gainDb} onChange={(event)=>setGainDb(Number(event.target.value))} className="mt-1 w-full rounded-md border border-white/10 bg-[#0B0D11] px-2 py-2 text-sm text-white"/>
        </label>
        <label className="text-xs text-[#B7C1CC]">Fade in (seconds)
          <input type="number" min="0" max="300" step="0.5" value={fadeInSeconds} onChange={(event)=>setFadeInSeconds(Number(event.target.value))} className="mt-1 w-full rounded-md border border-white/10 bg-[#0B0D11] px-2 py-2 text-sm text-white"/>
        </label>
        <label className="text-xs text-[#B7C1CC]">Fade out (seconds)
          <input type="number" min="0" max="300" step="0.5" value={fadeOutSeconds} onChange={(event)=>setFadeOutSeconds(Number(event.target.value))} className="mt-1 w-full rounded-md border border-white/10 bg-[#0B0D11] px-2 py-2 text-sm text-white"/>
        </label>
        <p className="text-[11px] text-[#84909E] sm:col-span-3">Creates a new PCM16 WAV version. Gain is peak-limited to prevent clipping; fade settings are applied to the new copy only. Original audio is preserved.</p>
      </div>
      {projectTracks.length>=2 && <div className="mt-3 rounded-lg border border-sky-400/20 bg-black/20 p-3">
        <h3 className="text-sm font-semibold text-white">Automatic DJ queue planner</h3>
        <p className="mt-1 text-[11px] text-[#84909E]">Builds a deterministic listening order using BPM (including half/double-time), Camelot key compatibility, manually rated energy and track duration. Optional automatic replenishment can extend local playback from rights-cleared library masters.</p>
        <label className="mt-3 block text-xs text-[#B7C1CC]">Programme energy target · {djTargetEnergy.toFixed(2)}
          <input type="range" min="0" max="1" step="0.05" value={djTargetEnergy} onChange={(event)=>setDjTargetEnergy(Number(event.target.value))} className="mt-2 w-full accent-sky-400"/>
        </label>
        <details className="mt-3 rounded-md border border-white/10 p-2">
          <summary className="cursor-pointer text-xs font-semibold text-[#C5D0DC]">Set energy ratings for tracks (0 = calm, 1 = intense)</summary>
          <div className="mt-3 space-y-3">{projectTracks.map((track)=><label key={track.id} className="block text-[11px] text-[#B7C1CC]">{track.title} · {djEnergyByTrack[track.id]===undefined?'not rated':djEnergyByTrack[track.id].toFixed(2)}
            <input type="range" min="0" max="1" step="0.05" value={djEnergyByTrack[track.id]??0.5} onChange={(event)=>setDjEnergyByTrack((previous)=>({...previous,[track.id]:Number(event.target.value)}))} className="mt-1 w-full accent-sky-400"/>
          </label>)}</div>
        </details>
        <div className="mt-3 rounded-lg border border-emerald-400/20 bg-emerald-400/5 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h4 className="text-xs font-semibold text-emerald-100">Local DJ playback engine</h4><p className="text-[10px] text-[#84909E]">Plays saved audio from this browser with scheduled equal-power crossfades and optional RMS level matching.</p></div>
            <span className="rounded bg-black/30 px-2 py-1 text-[10px] uppercase tracking-wide text-emerald-200">{djPlayback.status}</span>
          </div>
          <p className="mt-2 text-xs text-white">{djPlayback.currentTrackTitle ?? djPlayback.message}</p>
          {djPlayback.durationSeconds>0 && <div className="mt-2"><div className="h-1.5 overflow-hidden rounded bg-white/10"><div className="h-full bg-emerald-400" style={{width:`${Math.min(100,djPlayback.positionSeconds/djPlayback.durationSeconds*100)}%`}}/></div><p className="mt-1 text-[10px] text-[#84909E] tabular-nums">{Math.floor(djPlayback.positionSeconds)}s / {Math.floor(djPlayback.durationSeconds)}s · Track {Math.min(djPlayback.trackIndex+1,djPlayback.trackCount)} of {djPlayback.trackCount}</p></div>}
          <label className="mt-3 block text-[11px] text-[#B7C1CC]">Automatic top-up genre
            <select aria-label="Automatic queue genre" value={djReplenishmentGenre} disabled={djPlayback.status==='playing'||djPlayback.status==='paused'||djPlayback.status==='preparing'} onChange={(event)=>setDjReplenishmentGenre(event.target.value)} className="mt-1 w-full rounded-md border border-white/10 bg-[#0B0D11] px-2 py-2 text-xs text-white"><option value="">All eligible genres</option>{availableDjGenres.map((genre)=><option key={genre} value={genre}>{genre}</option>)}</select>
          </label>
          <label className="mt-3 flex items-start gap-2 text-[11px] text-[#B7C1CC]"><input type="checkbox" checked={autoQueueEnabled} disabled={djPlayback.status==='playing'||djPlayback.status==='paused'||djPlayback.status==='preparing'} onChange={(event)=>setAutoQueueEnabled(event.target.checked)} className="mt-0.5 accent-emerald-400"/><span><strong className="text-emerald-100">Automatically replenish queue</strong><span className="block text-[10px] text-[#84909E]">Opt in to append approved/on-air masters with broadcast or commercial permission when two tracks remain. This is local playback, not a public station stream.</span></span></label>
          <p className="mt-2 text-[10px] text-[#9FB4C8]" role="status">{autoQueueStatus.message}{autoQueueStatus.error ? ` · ${autoQueueStatus.error}` : ''}</p>
          <label className="mt-3 block text-[11px] text-[#B7C1CC]">Master volume · {Math.round(djMasterVolume*100)}%
            <input aria-label="DJ master volume" type="range" min="0" max="1" step="0.01" value={djMasterVolume} onChange={(event)=>{const value=Number(event.target.value);setDjMasterVolume(value);djPlayerRef.current?.setMasterVolume(value);}} className="mt-1 w-full accent-emerald-400"/>
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={button} disabled={automaticQueue.length===0||djPlayback.status==='preparing'||djPlayback.status==='playing'||djPlayback.status==='paused'} onClick={()=>void startLocalDjPlayback()}>{djPlayback.status==='ended'?'Play queue again':'Play automatic queue'}</button>
            <button type="button" className={button} disabled={djPlayback.status!=='playing'} onClick={()=>void pauseLocalDjPlayback()}>Pause</button>
            <button type="button" className={button} disabled={djPlayback.status!=='paused'} onClick={()=>void resumeLocalDjPlayback()}>Resume</button>
            <button type="button" className={button} disabled={djPlayback.status==='idle'} onClick={()=>void stopLocalDjPlayback()}>Stop</button>
          </div>
          <p className="mt-2 text-[10px] text-[#84909E]">Mobile guardrails: maximum eight tracks, five minutes per track and 24 million decoded channel samples per session. Keep this tab open for reliable transitions; Android background/locked-screen behaviour still requires OPPO A6x testing. No upload, provider call or broadcast occurs.</p>
        </div>
        <ol className="mt-3 space-y-2">{automaticQueue.map((entry)=><li key={entry.track.id} className="flex items-start gap-3 rounded-md border border-white/8 p-2">
          <span className="rounded bg-sky-400/15 px-2 py-1 text-xs font-semibold text-sky-200">{entry.position}</span>
          <div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold text-white">{entry.track.title}</p>
            <p className="text-[10px] text-[#84909E]">{entry.track.tempoBpm??'Tempo unknown'} BPM · {entry.track.key||'Key unknown'} · {djEnergyByTrack[entry.track.id]===undefined?'Energy unrated':`Energy ${djEnergyByTrack[entry.track.id].toFixed(2)}`}</p>
            {entry.transitionFromPrevious && <p className="mt-1 text-[10px] text-[#9FB4C8]">Transition score {(entry.transitionFromPrevious.score*100).toFixed(0)}% · {entry.transitionFromPrevious.overlapSeconds.toFixed(1)}s suggested overlap · {entry.transitionFromPrevious.keyCompatibility} key match</p>}
          </div>
        </li>)}</ol>
        <p className="mt-2 text-[10px] text-[#84909E]">The initial order is a planning recommendation. Automatic local queue extension is separately opt-in and rights-filtered; public server-stream scheduling and live broadcast mixing remain separate release gates.</p>
      </div>}
      {projectTracks.length>=2 && <div className="mt-3 rounded-lg border border-amber-400/20 bg-black/20 p-3">
        <h3 className="text-sm font-semibold text-white">DJ transition renderer</h3>
        <p className="mt-1 text-[11px] text-[#84909E]">Render an audible equal-power crossfade between two saved tracks. This creates a separate WAV master; neither source is changed.</p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-xs text-[#B7C1CC]">Track A · plays first
            <select value={crossfadeFirstId} onChange={(event)=>setCrossfadeFirstId(event.target.value)} className="mt-1 w-full rounded-md border border-white/10 bg-[#0B0D11] px-2 py-2 text-sm text-white">
              <option value="">Choose first track</option>{projectTracks.map((track)=><option key={track.id} value={track.id}>{track.title} · v{track.version}</option>)}
            </select>
          </label>
          <label className="text-xs text-[#B7C1CC]">Track B · plays second
            <select value={crossfadeSecondId} onChange={(event)=>setCrossfadeSecondId(event.target.value)} className="mt-1 w-full rounded-md border border-white/10 bg-[#0B0D11] px-2 py-2 text-sm text-white">
              <option value="">Choose second track</option>{projectTracks.map((track)=><option key={track.id} value={track.id}>{track.title} · v{track.version}</option>)}
            </select>
          </label>
          <label className="text-xs text-[#B7C1CC] sm:col-span-2">Overlap duration (seconds)
            <input type="number" min="0.5" max="12" step="0.5" value={crossfadeOverlap} onChange={(event)=>setCrossfadeOverlap(Number(event.target.value))} className="mt-1 w-full rounded-md border border-white/10 bg-[#0B0D11] px-2 py-2 text-sm text-white"/>
          </label>
        </div>
        <label className="mt-3 flex items-start gap-2 text-xs text-[#B7C1CC]">
          <input type="checkbox" checked={matchDjLevels} onChange={(event)=>setMatchDjLevels(event.target.checked)} className="mt-0.5 accent-amber-400"/>
          <span><strong>Match track loudness before transition</strong><span className="block text-[10px] text-[#84909E]">RMS-based level matching toward -18 dBFS, bounded gain and a 0.95 peak ceiling. This is not LUFS broadcast loudness normalisation.</span></span>
        </label>
        <button type="button" className={button+' mt-3'} disabled={crossfadeBusy||!crossfadeFirstId||!crossfadeSecondId||crossfadeFirstId===crossfadeSecondId} onClick={()=>void createDjCrossfade()}>{crossfadeBusy?'Rendering mix…':'Render DJ crossfade WAV'}</button>
        <p className="mt-2 text-[10px] text-[#84909E]">Mobile limits: mono/stereo, matching sample rates, 10 minutes per source, 12-second maximum overlap and bounded output memory. Output permissions default to unknown.</p>
      </div>}
      {projectTracks.length===0 ? <p className="mt-2 text-sm text-[#8995A3]">No saved audio assets are attached to this project yet. Generate a track in AI Creator and use “Start production + save master”.</p> :
      <div className="mt-3 space-y-3">{projectTracks.map((track)=><div key={track.id} className="rounded-lg border border-white/10 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><strong className="text-sm text-white">{track.title}</strong><p className="text-xs text-[#9AA4B2]">v{track.version} · {track.provider} / {track.providerModel} · {track.mimeType} · {Math.ceil(track.audioBytes/1024)} KiB</p></div><span className="text-xs text-amber-200">{track.status}</span></div>
        <audio controls preload="metadata" className="mt-3 w-full" src={audioUrls[track.id]} />
        <div className="mt-2 flex flex-wrap gap-2"><button type="button" className={button} disabled={analyzingId===track.id} onClick={()=>void analyzeTrack(track)}>{analyzingId===track.id?'Analysing…':'Analyse audio'}</button><button type="button" className={button} disabled={busy||track.status==='review'} onClick={()=>void markTrack(track.id,'review')}>Send to review</button><button type="button" className={button} disabled={busy||track.status==='approved'} onClick={()=>void markTrack(track.id,'approved')}>Approve master</button></div>
        <button type="button" className={button+' mt-2'} disabled={processingId===track.id||track.kind!=='master'} onClick={()=>void createProcessedRevision(track)}>{processingId===track.id?'Processing locally…':'Create processed WAV revision'}</button>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2"><label className="text-[11px] text-[#B7C1CC]">Compressor threshold: {compressorThresholdDb} dB<input aria-label="Compressor threshold" className="mt-1 w-full accent-amber-400" type="range" min="-36" max="-12" step="1" value={compressorThresholdDb} onChange={(event)=>setCompressorThresholdDb(Number(event.target.value))}/></label><label className="text-[11px] text-[#B7C1CC]">Compressor ratio: {compressorRatio.toFixed(1)}:1<input aria-label="Compressor ratio" className="mt-1 w-full accent-amber-400" type="range" min="1" max="6" step="0.5" value={compressorRatio} onChange={(event)=>setCompressorRatio(Number(event.target.value))}/></label></div>
        <button type="button" className={button+' mt-2 ml-2'} disabled={processingId===track.id||masteringId===track.id||track.kind!=='master'} onClick={()=>void createRmsMasteredRevision(track)}>{masteringId===track.id?'Mastering locally…':'Create RMS-mastered revision'}</button>
        <p className="mt-1 text-[10px] text-[#84909E]">Adjustable linked-stereo soft-knee compression ({compressorRatio.toFixed(1)}:1, {compressorThresholdDb} dB threshold), -18 dBFS RMS target and -1 dBFS sample-peak ceiling. This is not LUFS/EBU R128 mastering or true-peak limiting; spectral correction is not included.</p>
        {analysis[track.id] && <div className="mt-3 rounded-md border border-white/10 bg-black/20 p-3"><p className="text-xs font-semibold text-white">Local audio diagnostics</p><div className="mt-2 grid grid-cols-2 gap-2 text-[11px] text-[#B7C1CC] sm:grid-cols-3"><span>Duration: {analysis[track.id].durationSeconds.toFixed(2)}s</span><span>Sample rate: {analysis[track.id].sampleRate} Hz</span><span>Channels: {analysis[track.id].channelCount}</span><span>Sample peak: {analysis[track.id].peakAmplitude.toFixed(4)}</span><span>RMS: {analysis[track.id].rmsAmplitude.toFixed(4)}</span><span>Clipped: {(analysis[track.id].clippedSampleRatio*100).toFixed(3)}%</span></div>{analysis[track.id].warnings.length>0?<ul className="mt-2 list-disc pl-4 text-[11px] text-amber-200">{analysis[track.id].warnings.map((warning)=><li key={warning}>{warning}</li>)}</ul>:<p className="mt-2 text-[11px] text-emerald-300">No basic silence or clipping warning detected. This is not a mastering quality certification.</p>}</div>}
      </div>)}</div>}
    </section>
  </section>;
}
