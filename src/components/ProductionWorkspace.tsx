import { useCallback, useEffect, useMemo, useState } from 'react';
import { advanceProducerStage, type ProducerProject } from '../lib/producerWorkflow';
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
    setEvidence((previous) => {
      const nextItems = (previous[gateId] ?? []).filter((item) => item.id !== evidenceId);
      if (checked) nextItems.push({ id: evidenceId, note: 'Reviewed and verified by user in the production workspace.', verifiedByUser: true });
      const updated = { ...previous, [gateId]: nextItems };
      if (link) {
        const updatedLink = { ...link, evidence: updated };
        try { saveProductionLink(updatedLink); setLink(updatedLink); }
        catch (error) { setNotice(error instanceof Error ? error.message : 'Could not save evidence.'); }
      }
      return updated;
    });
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
        <button type="button" className={button+' mt-4'} disabled={link.producer.stage==='ready'||link.producer.status!=='active'} onClick={advance}>Advance production stage</button>
        <p className="mt-2 text-[11px] text-[#778493]">Evidence checkboxes are user attestations, not automatic audio-quality measurements. Producer state is stored in this browser; audio bytes remain in IndexedDB.</p>
      </> : <p className="mt-3 text-sm text-[#AAB4C0]">Start the workflow to attach production stages to this library project.</p>}
    </section>}
    <section className={panel}>
      <h2 className="text-lg font-semibold text-white">Linked Music Library assets</h2>
      {projectTracks.length===0 ? <p className="mt-2 text-sm text-[#8995A3]">No saved audio assets are attached to this project yet. Generate a track in AI Creator and use “Start production + save master”.</p> :
      <div className="mt-3 space-y-3">{projectTracks.map((track)=><div key={track.id} className="rounded-lg border border-white/10 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><strong className="text-sm text-white">{track.title}</strong><p className="text-xs text-[#9AA4B2]">v{track.version} · {track.provider} / {track.providerModel} · {track.mimeType} · {Math.ceil(track.audioBytes/1024)} KiB</p></div><span className="text-xs text-amber-200">{track.status}</span></div>
        <audio controls preload="metadata" className="mt-3 w-full" src={audioUrls[track.id]} />
        <div className="mt-2 flex flex-wrap gap-2"><button type="button" className={button} disabled={busy||track.status==='review'} onClick={()=>void markTrack(track.id,'review')}>Send to review</button><button type="button" className={button} disabled={busy||track.status==='approved'} onClick={()=>void markTrack(track.id,'approved')}>Approve master</button></div>
      </div>)}</div>}
    </section>
  </section>;
}
