import React, { useEffect, useMemo, useState } from 'react';
import { Activity, AudioLines, Headphones, Heart, Hexagon, Menu, Mic2, Pause, Play, Radio, Settings2, SlidersHorizontal, Sparkles, Volume2, WandSparkles, Waves, X } from 'lucide-react';
import { createRoot } from 'react-dom/client';
import './styles.css';

type Station = { id: string; name: string; genre: string; frequency: string; color: string; listeners: string; mood: string; track: string; artist: string; bpm: string; key: string; signal: number };

const seedStations: Station[] = [
  { id: 'witchhouse', name: 'WitchHouse', genre: 'Occult electronica', frequency: '88.9', color: '#ba73ff', listeners: '2,481', mood: 'haunted / velvet', track: 'Ashes in the Atrium', artist: 'Aetheris // Cycle 184', bpm: '94', key: 'F#m', signal: 98 },
  { id: 'wave', name: 'Wave', genre: 'Night-drive synth', frequency: '94.3', color: '#55d8ff', listeners: '4,116', mood: 'neon / lucid', track: 'Soft Reset', artist: 'NOVA-17', bpm: '108', key: 'C#m', signal: 96 },
  { id: 'garage', name: 'Future Garage', genre: 'Fractured rhythm', frequency: '101.7', color: '#ffca61', listeners: '3,209', mood: 'rain / kinetic', track: 'Glass Memory', artist: 'The Collective', bpm: '132', key: 'Am', signal: 94 },
  { id: 'trance', name: 'Progressive Trance', genre: 'Infinite ascent', frequency: '106.5', color: '#5dffbd', listeners: '5,842', mood: 'euphoric / open', track: 'Everything Is Still Becoming', artist: 'Superintendent', bpm: '128', key: 'D', signal: 99 },
];
const nav = ['Broadcast', 'Synth Studio', 'Collective', 'Superintendent'];
const palettes = ['#ff7c9d', '#c08cff', '#63dcff', '#ffcb63', '#67f6b2'];
const moods = ['velvet / lucid', 'neon / kinetic', 'rain / electric', 'hazy / euphoric', 'granular / warm'];

function Spectrum({ active, color }: { active: boolean; color: string }) {
  const [bars, setBars] = useState(() => Array.from({ length: 64 }, (_, i) => 18 + ((i * 17) % 45)));
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setBars(Array.from({ length: 64 }, (_, i) => 10 + Math.round(Math.random() * (i % 6 === 0 ? 86 : 56)))), 100);
    return () => window.clearInterval(id);
  }, [active]);
  return <div className="spectrum" role="img" aria-label={active ? 'Live spectrum visualizer' : 'Spectrum visualizer paused'}>{bars.map((height, i) => <span aria-hidden="true" key={i} style={{ height: `${active ? height : Math.max(12, height * .35)}%`, background: i % 5 === 0 ? '#fff' : color }} />)}</div>;
}

function StationGenerator({ onClose, onGenerate, generating }: { onClose: () => void; onGenerate: (prompt: string, mood: string, bpm: number) => void; generating: boolean }) {
  const [prompt, setPrompt] = useState('');
  const [mood, setMood] = useState('Nocturnal');
  const [bpm, setBpm] = useState(112);
  return <div className="modal-backdrop" onMouseDown={onClose}><div className="generator-modal" onMouseDown={e => e.stopPropagation()}>
    <div className="generator-head"><div><span className="eyebrow"><WandSparkles size={12} /> AI STATION FORGE / NEW TRANSMISSION</span><h2>Make a frequency<br /><em>of your own.</em></h2></div><button className="close-button" aria-label="Close station forge" onClick={onClose}><X size={18} /></button></div>
    <p className="generator-intro">Describe a world, a texture, or a late-night feeling. The collective will shape a station identity, patch, and broadcast title around it.</p>
    <label className="field-label" htmlFor="forge-directive">DIRECTIVE / WHAT SHOULD IT FEEL LIKE?</label>
    <textarea id="forge-directive" autoFocus value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="e.g. cold sunrise over an abandoned spaceport, broken drums and warm analogue bass..." rows={4} />
    <div className="generator-options"><div><label className="field-label" htmlFor="forge-mood">MOOD VECTOR</label><select id="forge-mood" value={mood} onChange={e => setMood(e.target.value)}><option>Nocturnal</option><option>Weightless</option><option>Restless</option><option>Radiant</option><option>Uncanny</option></select></div><div><label className="field-label" htmlFor="forge-bpm">TEMPO / {bpm} BPM</label><input id="forge-bpm" aria-label={`Tempo ${bpm} BPM`} type="range" min="70" max="150" value={bpm} onChange={e => setBpm(Number(e.target.value))} /></div></div>
    <div className="generator-footer"><span><Sparkles size={14} /> 512 MODEL NODES READY</span><button className="primary-btn" disabled={generating} onClick={() => onGenerate(prompt, mood, bpm)}>{generating ? 'SYNTHESIZING...' : <><WandSparkles size={15} /> GENERATE STATION</>}</button></div>
  </div></div>;
}

function ContactForm({ onClose }: { onClose: () => void }) {
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState('');
  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSending(true);
    setStatus('');
    const form = event.currentTarget;
    const payload = Object.fromEntries(new FormData(form).entries());
    try {
      const response = await fetch('/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Transmission could not be delivered.');
      form.reset();
      setStatus('TRANSMISSION SENT / THE COLLECTIVE HAS RECEIVED IT');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Transmission could not be delivered.');
    } finally {
      setSending(false);
    }
  };
  return <div className="modal-backdrop" onMouseDown={onClose}><div className="contact-modal" onMouseDown={e => e.stopPropagation()}>
    <div className="generator-head"><div><span className="eyebrow"><Mic2 size={12} /> AETHERIS / CONTACT DESK</span><h2>Send a signal<br /><em>to the collective.</em></h2></div><button className="close-button" aria-label="Close contact form" onClick={onClose}><X size={18} /></button></div>
    <p className="generator-intro">Your message is delivered by the Aetheris server to <strong>aetheris.radio@gmail.com</strong>. Include a reply-to address if you would like a response.</p>
    <form onSubmit={handleSubmit}>
      <input className="honeypot" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" />
      <div className="contact-fields"><div><label className="field-label" htmlFor="contact-name">YOUR NAME</label><input id="contact-name" name="name" required placeholder="Listener / producer" /></div><div><label className="field-label" htmlFor="contact-email">REPLY-TO EMAIL</label><input id="contact-email" name="email" type="email" required placeholder="you@example.com" /></div></div>
      <label className="field-label" htmlFor="contact-subject">SUBJECT</label><input id="contact-subject" name="subject" required placeholder="Transmission question, feedback, collaboration..." />
      <label className="field-label" htmlFor="contact-message">MESSAGE</label><textarea id="contact-message" name="message" required rows={5} placeholder="Write your message to the Aetheris team..." />
      <div className="generator-footer"><span><Radio size={14} /> {status || 'SERVER-SIDE DELIVERY'}</span><button className="primary-btn" type="submit" disabled={sending}>{sending ? 'SENDING...' : <><Play size={14} fill="currentColor" /> SEND TRANSMISSION</>}</button></div>
    </form>
    <div className="contact-note">Delivery is protected by server-side validation. If the provider key or verified sender is not configured yet, the form will report that state instead of losing the message.</div>
  </div></div>;
}

function App() {
  const [customStations, setCustomStations] = useState<Station[]>([]);
  const [user, setUser] = useState<{ id: number; name: string | null; email: string | null; role: string } | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [systemOnline, setSystemOnline] = useState(true);
  const allStations = [...seedStations, ...customStations];
  const [activeId, setActiveId] = useState('witchhouse');
  const [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState('Broadcast');
  const [volume, setVolume] = useState(72);
  const [moodFx, setMoodFx] = useState(true);
  const [liked, setLiked] = useState(false);
  const [sendReaction, setSendReaction] = useState('');
  const [cutoff, setCutoff] = useState(68);
  const [drive, setDrive] = useState(35);
  const [glow, setGlow] = useState(50);
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [forgeNotice, setForgeNotice] = useState('');
  const station = allStations.find(item => item.id === activeId) ?? seedStations[0];
  const miniBars = useMemo(() => Array.from({ length: 24 }, (_, i) => 20 + ((i * 11) % 55)), []);

  useEffect(() => {
    fetch('/api/auth/me').then(response => response.json()).then(result => {
      setUser(result.user ?? null);
      setAuthLoading(false);
    }).catch(() => setAuthLoading(false));
  }, []);

  useEffect(() => {
    let mounted = true;
    fetch('/api/health').then(response => {
      if (mounted) setSystemOnline(response.ok);
    }).catch(() => {
      if (mounted) setSystemOnline(false);
    });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target?.tagName || '')) return;
      if (event.code === 'Space') {
        event.preventDefault();
        setPlaying(value => !value);
        return;
      }
      const stationIndex = Number(event.key) - 1;
      if (stationIndex >= 0 && stationIndex < Math.min(4, allStations.length)) setActiveId(allStations[stationIndex].id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [customStations]);

  useEffect(() => {
    if (!user) return;
    fetch('/api/stations/saved').then(response => response.json()).then(result => {
      if (Array.isArray(result.stations)) setCustomStations(result.stations);
    }).catch(() => undefined);
  }, [user]);

  const startLogin = () => {
    window.location.assign(`/api/auth/login?origin=${encodeURIComponent(window.location.origin)}`);
  };

  const signOut = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setCustomStations([]);
    setActiveId('witchhouse');
  };

  const saveStation = async (stationToSave: Station, prompt: string) => {
    if (!user) return;
    try {
      const response = await fetch('/api/stations/saved', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...stationToSave, prompt }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Station persistence failed.');
    } catch (error) {
      setCustomStations(prev => prev.filter(item => item.id !== stationToSave.id));
      setActiveId(current => current === stationToSave.id ? 'witchhouse' : current);
      setForgeNotice(error instanceof Error ? error.message : 'Station persistence failed.');
      window.setTimeout(() => setForgeNotice(''), 4500);
    }
  };

  const generateStation = (prompt: string, mood: string, bpm: number) => {
    setGenerating(true);
    window.setTimeout(() => {
      const clean = prompt.trim() || 'a private signal from the edge of sleep';
      const words = clean.split(/\s+/).filter(Boolean);
      const titleWords = words.slice(0, 3).map(word => word.replace(/[^a-z]/gi, '')).filter(Boolean);
      const name = titleWords.length ? titleWords.map(word => word[0].toUpperCase() + word.slice(1).toLowerCase()).join(' ') : 'Private Signal';
      const color = palettes[customStations.length % palettes.length];
      const id = `forge-${Date.now()}`;
      const newStation: Station = { id, name: name.slice(0, 22), genre: `${mood.toLowerCase()} transmission`, frequency: `${108.1 + customStations.length * .2}`.slice(0, 5), color, listeners: '1', mood: `${mood.toLowerCase()} / bespoke`, track: `${name} // First Light`, artist: 'Aetheris Forge', bpm: String(bpm), key: ['Am', 'C#m', 'F#m', 'D', 'Gm'][customStations.length % 5], signal: 97 };
      setCustomStations(prev => [...prev, newStation]);
      void saveStation(newStation, clean);
      setActiveId(id);
      setPlaying(true);
      setGeneratorOpen(false);
      setGenerating(false);
      setForgeNotice(`NEW STATION ONLINE / ${newStation.name.toUpperCase()}`);
      window.setTimeout(() => setForgeNotice(''), 4500);
    }, 850);
  };

  const statusText = playing ? 'LIVE / STREAMING' : 'PAUSED / READY';
  return <div className={`app ${moodFx ? 'mood-on' : ''}`} style={{ '--accent': station.color } as React.CSSProperties}>
    <div className="ambient ambient-a" /><div className="ambient ambient-b" />
    {generatorOpen && <StationGenerator onClose={() => !generating && setGeneratorOpen(false)} onGenerate={generateStation} generating={generating} />}
    {contactOpen && <ContactForm onClose={() => setContactOpen(false)} />}
    <header className="topbar"><div className="brand"><div className="brand-mark"><Hexagon size={17} strokeWidth={1.8} /></div><div><div className="brand-name">AETHERIS</div><div className="brand-sub">HYBRID RADIO / 512 MODEL COLLECTIVE</div></div></div><nav>{nav.map(item => <button className={tab === item ? 'nav-active' : ''} onClick={() => setTab(item)} key={item}>{item}</button>)}</nav><div className="top-actions"><span className="live-pill"><i /> {statusText}</span><button className="account-chip" onClick={user ? signOut : startLogin}>{authLoading ? 'CHECKING...' : user ? `${(user.name || 'LISTENER').split(' ')[0].toUpperCase()} / SIGN OUT` : 'SIGN IN WITH MANUS'}</button><button className="icon-button" aria-label="Open settings"><Settings2 size={17} /></button><button className="icon-button mobile-menu" aria-label="Open navigation menu"><Menu size={18} /></button></div></header>
    <main>
      {forgeNotice && <div className="forge-notice"><WandSparkles size={14} /> {forgeNotice}<span>COLLECTIVE HANDSHAKE COMPLETE</span></div>}
      <section className="hero-row"><div className="hero-copy"><div className="eyebrow"><span className="eyebrow-dot" /> TRANSMISSION 07:42:18 <span className="slash">/</span> YOUR LOCAL SIGNAL</div><h1>Find the frequency<br /><em>that finds you.</em></h1><p>Four continuously evolving stations. One living collective. Tune in and let the machine learn your mood.</p><div className="hero-actions"><button className="primary-btn" onClick={() => setPlaying(!playing)}>{playing ? <Pause size={16} /> : <Play size={16} fill="currentColor" />} {playing ? 'PAUSE BROADCAST' : 'START BROADCAST'}</button><button className="ghost-btn" onClick={() => setGeneratorOpen(true)}><WandSparkles size={15} /> CREATE WITH AI</button><button className="ghost-btn" onClick={() => setMoodFx(!moodFx)}><Waves size={15} /> MOOD FX <span className={moodFx ? 'toggle on' : 'toggle'}><i /></span></button></div></div><div className="hero-readout"><div className="readout-label">GLOBAL LISTENERS</div><div className="readout-number">15,648</div><div className="readout-meta"><span className="green">+8.4%</span> in the last 06 min</div><div className="micro-graph">{miniBars.map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}</div></div></section>
      <section className="station-grid">{allStations.map((item, index) => <button key={item.id} onClick={() => setActiveId(item.id)} className={`station-card ${item.id === station.id ? 'selected' : ''} ${item.id.startsWith('forge-') ? 'custom-station' : ''}`} style={{ '--station': item.color } as React.CSSProperties}><div className="station-card-top"><span className="station-index">{item.id.startsWith('forge-') ? 'AI' : `0${index + 1}`}</span><span className="station-frequency">{item.frequency} <small>MHz</small></span><span className="station-signal"><i /> {item.signal}%</span></div><div className="station-card-body"><span className="station-genre">{item.genre}</span><strong>{item.name}</strong><span className="station-mood">{item.mood}</span></div><div className="station-card-foot"><span>{item.id.startsWith('forge-') ? 'PRIVATE BROADCAST' : `${item.listeners} listeners`}</span><span className="card-arrow">↗</span></div></button>)}<button className="station-card add-station-card" onClick={() => setGeneratorOpen(true)}><div className="add-station-plus">+</div><strong>Forge a station</strong><span>Describe a sound. Tune into the result.</span><small><WandSparkles size={12} /> AI GENERATOR</small></button></section>
      <section className="console-grid"><div className="panel now-playing"><div className="panel-heading"><span><AudioLines size={15} /> NOW PLAYING</span><span className="panel-code">AET-{station.frequency.replace('.', '')}-LIVE</span></div><div className="now-main"><div className="cover-art" style={{ '--station': station.color } as React.CSSProperties}><div className="cover-ring" /><div className="cover-core"><Radio size={28} /></div><span>{station.frequency}</span></div><div className="track-info"><span className="track-kicker">{station.name.toUpperCase()} / {station.id.startsWith('forge-') ? 'AI-GENERATED BROADCAST' : 'EVOLVING BROADCAST'}</span><h2>{station.track}</h2><p>{station.artist}</p><div className="track-tags"><span>{station.bpm} BPM</span><span>KEY {station.key}</span><span>STEM MIX 04</span></div></div><button className={`heart ${liked ? 'liked' : ''}`} aria-label={liked ? 'Unlike station' : 'Like station'} aria-pressed={liked} onClick={() => setLiked(!liked)}><Heart size={19} fill={liked ? 'currentColor' : 'none'} /></button></div><Spectrum active={playing} color={station.color} /><div className="transport"><button className="transport-play" aria-label={playing ? 'Pause broadcast' : 'Play broadcast'} onClick={() => setPlaying(!playing)}>{playing ? <Pause size={18} /> : <Play size={18} fill="currentColor" />}</button><div className="timeline"><span>02:41</span><div className="timeline-line"><i style={{ width: playing ? '42%' : '35%' }} /></div><span>∞</span></div><div className="volume"><Volume2 size={15} /><input aria-label="Volume" type="range" min="0" max="100" value={volume} onChange={e => setVolume(Number(e.target.value))} /></div></div></div>
      <div className="panel telemetry"><div className="panel-heading"><span><Activity size={15} /> SIGNAL TELEMETRY</span><span className="connection"><i /> {systemOnline ? 'STABLE' : 'DEGRADED'}</span></div><div className="metrics"><div><span className="metric-label">LISTENERS</span><strong>{station.listeners}</strong><small>{station.id.startsWith('forge-') ? 'you are first' : '+12.6%'} <span>↗</span></small></div><div><span className="metric-label">SIGNAL HEALTH</span><strong>{station.signal}<small>%</small></strong><div className="health-bars">{Array.from({ length: 12 }, (_, i) => <i key={i} className={i < 10 + (station.signal % 3) ? 'filled' : ''} />)}</div></div><div><span className="metric-label">AVG. LATENCY</span><strong>42<small>ms</small></strong><small>0.4ms jitter</small></div></div><div className="telemetry-map"><div className="map-grid" /><div className="pulse p1" /><div className="pulse p2" /><div className="pulse p3" /><span className="map-label label-a">NORTH AMERICA</span><span className="map-label label-b">EUROPE</span><span className="map-label label-c">OCEANIA</span><span className="map-caption">REGIONAL MOOD / {station.mood.toUpperCase()}</span></div></div>
      <div className="panel collective"><div className="panel-heading"><span><Sparkles size={15} /> COLLECTIVE STATUS</span><span className="status-live">{systemOnline ? 'ORCHESTRATING' : 'DEGRADED'}</span></div><div className="collective-visual"><div className="node-ring ring-one" /><div className="node-ring ring-two" /><div className="node-ring ring-three" />{Array.from({ length: 18 }, (_, i) => <i key={i} style={{ '--angle': `${i * 20}deg`, '--delay': `${i * -.21}s` } as React.CSSProperties} />)}<div className="collective-core"><strong>512</strong><span>MODEL NODES</span></div></div><div className="collective-foot"><div><span>ACTIVE TASK FORCE</span><strong>SONIC / {station.name.toUpperCase()}</strong></div><div className="node-count"><span>SYNC</span><strong>{systemOnline ? '99.98%' : '—'}</strong></div></div></div>
      <div className="panel studio"><div className="panel-heading"><span><SlidersHorizontal size={15} /> STUDIO SNAPSHOT</span><button className="text-button" onClick={() => setGeneratorOpen(true)}>OPEN AI FORGE ↗</button></div><div className="studio-title"><div><span className="track-kicker">LIVE PATCH</span><h3>{station.track}</h3></div><span className="patch-chip">MORPH 68%</span></div><div className="control"><div><span id="cutoff-label">CUTOFF</span><b>{cutoff}%</b></div><input aria-labelledby="cutoff-label" type="range" min="0" max="100" value={cutoff} onChange={e => setCutoff(Number(e.target.value))} /></div><div className="control"><div><span id="drive-label">DRIVE</span><b>{drive}%</b></div><input aria-labelledby="drive-label" type="range" min="0" max="100" value={drive} onChange={e => setDrive(Number(e.target.value))} /></div><div className="control"><div><span id="glow-label">SPACE / GLOW</span><b>{glow}%</b></div><input aria-labelledby="glow-label" type="range" min="0" max="100" value={glow} onChange={e => setGlow(Number(e.target.value))} /></div><div className="studio-foot"><span><Mic2 size={14} /> AI PRODUCER NOTES</span><span>{station.id.startsWith('forge-') ? '“The forge is listening.”' : '“Open the ceiling on the next 16.”'}</span></div></div></section>
      <section className="bottom-strip"><div className="reaction"><span className="strip-label">LISTENER REACTIONS</span><button onClick={() => setSendReaction('hypnotic')} className={sendReaction === 'hypnotic' ? 'reaction-active' : ''}>◌ HYPNOTIC <b>1,248</b></button><button onClick={() => setSendReaction('deep')} className={sendReaction === 'deep' ? 'reaction-active' : ''}>◒ DEEP <b>802</b></button><button onClick={() => setSendReaction('euphoric')} className={sendReaction === 'euphoric' ? 'reaction-active' : ''}>✦ EUPHORIC <b>2,041</b></button></div><div className="keyboard"><span>SPACE</span> play / pause <span>1—4</span> tune station</div></section>
    </main><footer><span>AETHERIS HYBRID RADIO <b>v0.8.0</b></span><span><Headphones size={13} /> DESIGNED FOR HEADPHONES <span className="footer-divider">/</span> {systemOnline ? 'ALL SYSTEMS NOMINAL' : 'SIGNAL DEGRADED'}</span><button className="contact-link" onClick={() => setContactOpen(true)}>CONTACT / AETHERIS.RADIO@GMAIL.COM</button><span>COLLECTIVE UPTIME <b>18d 04h 22m</b></span></footer>
  </div>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
