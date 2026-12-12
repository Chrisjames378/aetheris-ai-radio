import { useEffect, useMemo, useState } from 'react';
import { advanceProducerStage, createProducerProject, type ProducerProject } from '../lib/producerWorkflow';
import { PRODUCER_QUALITY_GATES, evaluateProducerGate, type ProducerGateEvidence } from '../lib/producerQualityGates';
import { planQueueTransition } from '../lib/djQueuePlanner';
import { reduceContinuity, shouldAttemptReconnect, type ContinuitySnapshot } from '../lib/broadcastContinuity';
import { assessMobileAudioReadiness } from '../lib/mobileAudioReadiness';
import { clearProducerWorkspace, loadProducerWorkspace, saveProducerWorkspace } from '../lib/producerWorkspaceStorage';

const panel = 'rounded-xl border border-white/10 bg-[#11161D]/95 p-4 sm:p-5';
const field = 'mt-1 w-full rounded-md border border-white/15 bg-[#090D12] px-3 py-2 text-sm text-white outline-none focus:border-amber-400';
const label = 'block text-xs font-medium text-[#AAB4C0]';
const button = 'rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-400/20 disabled:cursor-not-allowed disabled:opacity-40';

export function ProducerDjWorkspace() {
  const [brief, setBrief] = useState({ title: '', genre: 'Electronic', mood: 'Atmospheric', bpm: '120', key: 'A minor', duration: '180', vocalMode: 'instrumental' as 'instrumental' | 'vocal' | 'undecided', creativeDirection: '' });
  const [project, setProject] = useState<ProducerProject | null>(null);
  const [evidence, setEvidence] = useState<Record<string, ProducerGateEvidence[]>>({});
  const [notice, setNotice] = useState('');
  const [storageReady, setStorageReady] = useState(false);
  const [storageRecoveryRequired, setStorageRecoveryRequired] = useState(false);
  const [storageStatus, setStorageStatus] = useState('Loading saved producer workspace…');
  const [fromDuration, setFromDuration] = useState('210');
  const [toDuration, setToDuration] = useState('195');
  const [fromBpm, setFromBpm] = useState('120');
  const [toBpm, setToBpm] = useState('124');
  const [overlap, setOverlap] = useState('8000');
  const [continuity, setContinuity] = useState<ContinuitySnapshot>({ state: 'playing', consecutiveFailures: 0 });
  const [mobile, setMobile] = useState({ audioContextAvailable: true, mediaElementAvailable: true, secureContext: window.isSecureContext, documentVisible: document.visibilityState === 'visible', networkOnline: navigator.onLine, autoplayBlocked: false });

  useEffect(() => {
    try {
      const loaded = loadProducerWorkspace(window.localStorage);
      if (!loaded.ok) {
        setStorageStatus(loaded.error);
        setStorageRecoveryRequired(true);
        return;
      }
      if (loaded.draft) {
        setBrief(loaded.draft.brief);
        setProject(loaded.draft.project);
        setEvidence(loaded.draft.evidence);
        setStorageStatus('Restored your producer draft from this browser.');
      } else {
        setStorageStatus('Local draft storage is ready.');
      }
      setStorageReady(true);
    } catch {
      setStorageStatus('Browser storage is unavailable; you can continue, but this workspace will not survive a reload.');
      setStorageReady(true);
    }
  }, []);

  const startFreshWorkspace = () => {
    try {
      const cleared = clearProducerWorkspace(window.localStorage);
      if (!cleared.ok) {
        setStorageStatus(cleared.error);
        return;
      }
      setProject(null);
      setEvidence({});
      setStorageRecoveryRequired(false);
      setStorageReady(true);
      setStorageStatus('Started a fresh workspace. The invalid saved draft was cleared on this device.');
    } catch {
      setStorageStatus('Could not access browser storage to reset the saved draft.');
    }
  };

  useEffect(() => {
    if (!storageReady) return;
    try {
      const saved = saveProducerWorkspace(window.localStorage, { brief, project, evidence });
      setStorageStatus(saved.ok ? 'Draft saved on this device.' : saved.error);
    } catch {
      setStorageStatus('Browser storage is unavailable; this workspace may not survive a reload.');
    }
  }, [brief, project, evidence, storageReady]);

  const transition = useMemo(() => {
    try {
      return planQueueTransition(
        { id: 'current-track', durationMs: Number(fromDuration) * 1000, bpm: Number(fromBpm) },
        { id: 'next-track', durationMs: Number(toDuration) * 1000, bpm: Number(toBpm) },
        Number(overlap)
      );
    } catch { return null; }
  }, [fromDuration, toDuration, fromBpm, toBpm, overlap]);

  useEffect(() => {
    const refresh = () => setMobile((current) => ({
      ...current,
      networkOnline: navigator.onLine,
      documentVisible: document.visibilityState === 'visible',
      secureContext: window.isSecureContext,
    }));
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  const readiness = assessMobileAudioReadiness(mobile);
  const updateBrief = (key: keyof typeof brief, value: string) => setBrief((prev) => ({ ...prev, [key]: value }));
  const transitionFields: Array<{ label: string; value: string; onChange: (value: string) => void }> = [
    { label: 'Current duration (s)', value: fromDuration, onChange: setFromDuration },
    { label: 'Next duration (s)', value: toDuration, onChange: setToDuration },
    { label: 'Current BPM', value: fromBpm, onChange: setFromBpm },
    { label: 'Next BPM', value: toBpm, onChange: setToBpm },
    { label: 'Requested overlap (ms)', value: overlap, onChange: setOverlap },
  ];

  const createProject = () => {
    try {
      const next = createProducerProject({
        id: `producer-${Date.now()}`,
        brief: { title: brief.title, genre: brief.genre, mood: brief.mood, targetBpm: Number(brief.bpm), targetKey: brief.key, durationSeconds: Number(brief.duration), vocalMode: brief.vocalMode, creativeDirection: brief.creativeDirection },
        createdAt: Date.now(),
      });
      setProject(next); setEvidence({}); setNotice('Production brief created. No music-generation request was sent.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not create production brief.'); }
  };

  const toggleEvidence = (gateId: string, evidenceId: string, checked: boolean) => {
    setEvidence((prev) => {
      const current = prev[gateId] ?? [];
      const next = current.filter((item) => item.id !== evidenceId);
      if (checked) next.push({ id: evidenceId, note: 'Reviewed in workspace', verifiedByUser: true });
      return { ...prev, [gateId]: next };
    });
  };

  const advance = () => {
    if (!project) return;
    const gateId = project.stage === 'concept' ? null : project.stage === 'ready' ? null : project.stage;
    if (gateId && gateId in Object.fromEntries(PRODUCER_QUALITY_GATES.map((gate) => [gate.id, true]))) {
      const gate = evaluateProducerGate(gateId as (typeof PRODUCER_QUALITY_GATES)[number]['id'], evidence[gateId] ?? []);
      if (!gate.passed) { setNotice('Complete and verify the required quality evidence for this stage before advancing.'); return; }
    }
    try {
      setProject(advanceProducerStage(project, project.revision, Date.now()));
      setNotice('Production stage advanced.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Stage could not advance.'); }
  };

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300">Aetheris production suite</p><h1 className="mt-1 text-2xl font-semibold text-white">Producer & DJ Workspace</h1><p className="mt-1 max-w-2xl text-sm text-[#98A4B2]">Plan a track, check production evidence, preview DJ transition maths and inspect mobile playback readiness.</p></div>
        <span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-3 py-1 text-xs text-emerald-200">Local workflow · no paid AI calls</span>
      </div>

      {notice && <div role="status" className="rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-sm text-amber-100">{notice}</div>}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className={panel}>
          <h2 className="text-lg font-semibold text-white">1. Executive producer brief</h2>
          <p className="mt-1 text-xs text-[#8995A3]">Create and advance a structured production plan. This does not generate audio.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className={label}>Track title<input className={field} value={brief.title} onChange={e=>updateBrief('title',e.target.value)} placeholder="Enter a working title" /></label>
            <label className={label}>Genre<input className={field} value={brief.genre} onChange={e=>updateBrief('genre',e.target.value)} /></label>
            <label className={label}>Mood<input className={field} value={brief.mood} onChange={e=>updateBrief('mood',e.target.value)} /></label>
            <label className={label}>Tempo (BPM)<input className={field} type="number" min="30" max="300" value={brief.bpm} onChange={e=>updateBrief('bpm',e.target.value)} /></label>
            <label className={label}>Key<input className={field} value={brief.key} onChange={e=>updateBrief('key',e.target.value)} /></label>
            <label className={label}>Duration (seconds)<input className={field} type="number" min="1" max="3600" value={brief.duration} onChange={e=>updateBrief('duration',e.target.value)} /></label>
            <label className={label}>Vocal direction<select className={field} value={brief.vocalMode} onChange={e=>updateBrief('vocalMode',e.target.value)}><option value="instrumental">Instrumental</option><option value="vocal">Vocal</option><option value="undecided">Undecided</option></select></label>
            <label className={label + ' sm:col-span-2'}>Creative direction<textarea className={field} rows={3} value={brief.creativeDirection} onChange={e=>updateBrief('creativeDirection',e.target.value)} placeholder="Describe the sound, energy, references and intended audience." /></label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3"><button type="button" className={button} onClick={createProject} disabled={!storageReady}>Create production brief</button>{project && <span className="text-xs text-[#9AA6B2]">Revision {project.revision} · {project.stage.replace('_',' ')}</span>}<span role="status" aria-live="polite" className="text-xs text-[#9AA6B2]">{storageStatus}</span>{storageRecoveryRequired && <button type="button" className={button} onClick={startFreshWorkspace}>Start fresh and clear invalid saved draft</button>}</div>
          {project && <div className="mt-4 rounded-lg border border-white/10 bg-black/20 p-3"><div className="flex justify-between gap-3"><strong className="text-sm text-white">{project.brief.title}</strong><span className="text-xs text-amber-200">{project.status}</span></div><div className="mt-2 flex flex-wrap gap-1.5">{['concept','composition','arrangement','sound_design','mix','master','ready'].map((stage,i)=><span key={stage} className={'rounded px-2 py-1 text-[10px] '+(i<=['concept','composition','arrangement','sound_design','mix','master','ready'].indexOf(project.stage)?'bg-amber-400/15 text-amber-200':'bg-white/5 text-[#687482]')}>{stage.replace('_',' ')}</span>)}</div><button type="button" className={button+' mt-3'} onClick={advance} disabled={project.stage==='ready' || project.status!=='active'}>Advance one stage</button></div>}
        </section>

        <section className={panel}>
          <h2 className="text-lg font-semibold text-white">2. Production quality evidence</h2>
          <p className="mt-1 text-xs text-[#8995A3]">Mark checks only after they have actually been reviewed. These are user attestations, not automated audio measurements.</p>
          <div className="mt-4 space-y-3">{PRODUCER_QUALITY_GATES.map(gate=>{const result=evaluateProducerGate(gate.id,evidence[gate.id]??[]);return <div key={gate.id} className="rounded-lg border border-white/10 p-3"><div className="flex items-center justify-between gap-2"><strong className="text-sm text-white">{gate.label}</strong><span className={'text-[11px] '+(result.passed?'text-emerald-300':'text-[#9AA6B2]')}>{result.verifiedCount}/{gate.requiredEvidence.length} checked</span></div><div className="mt-2 grid gap-2 sm:grid-cols-2">{gate.requiredEvidence.map(item=><label key={item} className="flex items-center gap-2 text-xs text-[#C0C8D1]"><input type="checkbox" checked={(evidence[gate.id]??[]).some(x=>x.id===item)} onChange={e=>toggleEvidence(gate.id,item,e.target.checked)} className="accent-amber-400" />{item.replaceAll('-',' ')}</label>)}</div></div>})}</div>
        </section>

        <section className={panel}>
          <h2 className="text-lg font-semibold text-white">3. AI DJ transition planner</h2>
          <p className="mt-1 text-xs text-[#8995A3]">Calculates a safe overlap proposal. It does not start or mix live audio.</p>
          <div className="mt-4 grid grid-cols-2 gap-3">{transitionFields.map((item)=><label key={item.label} className={label}>{item.label}<input className={field} type="number" value={item.value} onChange={e=>item.onChange(e.target.value)} /></label>)}</div>
          {transition ? <div className="mt-4 rounded-lg bg-black/25 p-3"><div className="text-xs text-[#9AA6B2]">Recommended overlap</div><div className="mt-1 text-2xl font-semibold text-amber-200">{(transition.overlapMs/1000).toFixed(1)} seconds</div><p className="mt-1 text-xs text-[#AAB4C0]">BPM difference: {transition.bpmDelta ?? 'unknown'} · overlap is capped by track length and 12 seconds.</p></div> : <p role="alert" className="mt-3 text-xs text-red-300">Enter valid track lengths, BPM values and overlap.</p>}
        </section>

        <section className={panel}>
          <h2 className="text-lg font-semibold text-white">4. Broadcast & mobile readiness</h2>
          <p className="mt-1 text-xs text-[#8995A3]">Live browser diagnostics and a manual recovery-state simulator.</p>
          <div className="mt-3 flex flex-wrap gap-2"><span className="rounded bg-white/5 px-2 py-1 text-xs text-[#C0C8D1]">Network: {mobile.networkOnline?'online':'offline'}</span><span className="rounded bg-white/5 px-2 py-1 text-xs text-[#C0C8D1]">Page: {mobile.documentVisible?'visible':'backgrounded'}</span><span className="rounded bg-white/5 px-2 py-1 text-xs text-[#C0C8D1]">Secure context: {mobile.secureContext?'yes':'no'}</span></div>
          <div className="mt-3 flex flex-wrap gap-2"><button type="button" className={button} onClick={()=>setMobile(m=>({...m,networkOnline:navigator.onLine,documentVisible:document.visibilityState==='visible',secureContext:window.isSecureContext}))}>Refresh device checks</button><button type="button" className={button} onClick={()=>setContinuity(s=>reduceContinuity(s,'stream-error','Manual diagnostic test'))}>Simulate stream error</button><button type="button" className={button} onClick={()=>setContinuity(s=>reduceContinuity(s,'retry-succeeded'))}>Simulate recovery</button><button type="button" className={button} onClick={()=>setContinuity(s=>reduceContinuity(s,'operator-stop'))}>Stop retries</button></div>
          <div className="mt-3 text-xs text-[#C0C8D1]">Continuity: <strong className="text-amber-200">{continuity.state}</strong> · failures: {continuity.consecutiveFailures} · retry allowed: {shouldAttemptReconnect(continuity)?'yes':'no'}</div>
          <div className="mt-3 space-y-1">{readiness.blockers.map(x=><p key={x} className="text-xs text-red-300">Blocker: {x}</p>)}{readiness.warnings.map(x=><p key={x} className="text-xs text-amber-200">Warning: {x}</p>)}{readiness.ready&&readiness.warnings.length===0&&<p className="text-xs text-emerald-300">Basic browser playback prerequisites currently look available.</p>}</div>
          <p className="mt-3 text-[11px] text-[#718090]">Browser capability checks are not a physical-device audio test. Android may suspend background playback.</p>
        </section>
      </div>
    </section>
  );
}
