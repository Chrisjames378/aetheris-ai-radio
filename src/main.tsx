import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, AudioLines, ChevronDown, Headphones, Heart, Hexagon, Layers3, ListMusic, Menu, Mic2, Pause, Play, Radio, Settings2, SlidersHorizontal, Sparkles, Volume2, Waves, Zap } from 'lucide-react';
import './styles.css';

type Station = {
  id: string; name: string; genre: string; frequency: string; color: string; listeners: string; mood: string; track: string; artist: string; bpm: string; key: string; signal: number;
};

const stations: Station[] = [
  { id: 'witchhouse', name: 'WitchHouse', genre: 'Occult electronica', frequency: '88.9', color: '#ba73ff', listeners: '2,481', mood: 'haunted / velvet', track: 'Ashes in the Atrium', artist: 'Aetheris // Cycle 184', bpm: '94', key: 'F#m', signal: 98 },
  { id: 'wave', name: 'Wave', genre: 'Night-drive synth', frequency: '94.3', color: '#55d8ff', listeners: '4,116', mood: 'neon / lucid', track: 'Soft Reset', artist: 'NOVA-17', bpm: '108', key: 'C#m', signal: 96 },
  { id: 'garage', name: 'Future Garage', genre: 'Fractured rhythm', frequency: '101.7', color: '#ffca61', listeners: '3,209', mood: 'rain / kinetic', track: 'Glass Memory', artist: 'The Collective', bpm: '132', key: 'Am', signal: 94 },
  { id: 'trance', name: 'Progressive Trance', genre: 'Infinite ascent', frequency: '106.5', color: '#5dffbd', listeners: '5,842', mood: 'euphoric / open', track: 'Everything Is Still Becoming', artist: 'Superintendent', bpm: '128', key: 'D', signal: 99 },
];

const nav = ['Broadcast', 'Synth Studio', 'Collective', 'Superintendent'];

function Spectrum({ active, color }: { active: boolean; color: string }) {
  const [bars, setBars] = useState(() => Array.from({ length: 64 }, (_, i) => 18 + ((i * 17) % 45)));
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setBars(Array.from({ length: 64 }, (_, i) => 10 + Math.round(Math.random() * (i % 6 === 0 ? 86 : 56)))), 100);
    return () => window.clearInterval(id);
  }, [active]);
  return <div className="spectrum" aria-label="Live spectrum visualizer">{bars.map((height, i) => <span key={i} style={{ height: `${active ? height : Math.max(12, height * .35)}%`, background: i % 5 === 0 ? '#fff' : color }} />)}</div>;
}

function App() {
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
  const station = stations.find((item) => item.id === activeId)!;

  const statusText = playing ? 'LIVE / STREAMING' : 'PAUSED / READY';
  const miniBars = useMemo(() => Array.from({ length: 24 }, (_, i) => 20 + ((i * 11) % 55)), []);

  return <div className={`app ${moodFx ? 'mood-on' : ''}`} style={{ '--accent': station.color } as React.CSSProperties}>
    <div className="ambient ambient-a" /><div className="ambient ambient-b" />
    <header className="topbar">
      <div className="brand"><div className="brand-mark"><Hexagon size={17} strokeWidth={1.8} /></div><div><div className="brand-name">AETHERIS</div><div className="brand-sub">HYBRID RADIO / 512 MODEL COLLECTIVE</div></div></div>
      <nav>{nav.map(item => <button className={tab === item ? 'nav-active' : ''} onClick={() => setTab(item)} key={item}>{item}</button>)}</nav>
      <div className="top-actions"><span className="live-pill"><i /> {statusText}</span><button className="icon-button"><Settings2 size={17} /></button><button className="icon-button mobile-menu"><Menu size={18} /></button></div>
    </header>

    <main>
      <section className="hero-row">
        <div className="hero-copy"><div className="eyebrow"><span className="eyebrow-dot" /> TRANSMISSION 07:42:18 <span className="slash">/</span> YOUR LOCAL SIGNAL</div><h1>Find the frequency<br /><em>that finds you.</em></h1><p>Four continuously evolving stations. One living collective. Tune in and let the machine learn your mood.</p><div className="hero-actions"><button className="primary-btn" onClick={() => setPlaying(!playing)}>{playing ? <Pause size={16} /> : <Play size={16} fill="currentColor" />} {playing ? 'PAUSE BROADCAST' : 'START BROADCAST'}</button><button className="ghost-btn" onClick={() => setMoodFx(!moodFx)}><Waves size={15} /> MOOD FX <span className={moodFx ? 'toggle on' : 'toggle'}><i /></span></button></div></div>
        <div className="hero-readout"><div className="readout-label">GLOBAL LISTENERS</div><div className="readout-number">15,648</div><div className="readout-meta"><span className="green">+8.4%</span> in the last 06 min</div><div className="micro-graph">{miniBars.map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}</div></div>
      </section>

      <section className="station-grid">{stations.map(item => <button key={item.id} onClick={() => setActiveId(item.id)} className={`station-card ${item.id === station.id ? 'selected' : ''}`} style={{ '--station': item.color } as React.CSSProperties}><div className="station-card-top"><span className="station-index">0{stations.indexOf(item) + 1}</span><span className="station-frequency">{item.frequency} <small>MHz</small></span><span className="station-signal"><i /> {item.signal}%</span></div><div className="station-orb" /><div className="station-card-body"><span className="station-genre">{item.genre}</span><strong>{item.name}</strong><span className="station-mood">{item.mood}</span></div><div className="station-card-foot"><span>{item.listeners} listeners</span><span className="card-arrow">↗</span></div></button>)}</section>

      <section className="console-grid">
        <div className="panel now-playing"><div className="panel-heading"><span><AudioLines size={15} /> NOW PLAYING</span><span className="panel-code">AET-{station.frequency.replace('.', '')}-LIVE</span></div><div className="now-main"><div className="cover-art" style={{ '--station': station.color } as React.CSSProperties}><div className="cover-ring" /><div className="cover-core"><Radio size={28} /></div><span>{station.frequency}</span></div><div className="track-info"><span className="track-kicker">{station.name.toUpperCase()} / EVOLVING BROADCAST</span><h2>{station.track}</h2><p>{station.artist}</p><div className="track-tags"><span>{station.bpm} BPM</span><span>KEY {station.key}</span><span>STEM MIX 04</span></div></div><button className={`heart ${liked ? 'liked' : ''}`} onClick={() => setLiked(!liked)}><Heart size={19} fill={liked ? 'currentColor' : 'none'} /></button></div><Spectrum active={playing} color={station.color} /><div className="transport"><button className="transport-play" onClick={() => setPlaying(!playing)}>{playing ? <Pause size={18} /> : <Play size={18} fill="currentColor" />}</button><div className="timeline"><span>02:41</span><div className="timeline-line"><i style={{ width: playing ? '42%' : '35%' }} /></div><span>∞</span></div><div className="volume"><Volume2 size={15} /><input type="range" min="0" max="100" value={volume} onChange={e => setVolume(Number(e.target.value))} /></div></div></div>

        <div className="panel telemetry"><div className="panel-heading"><span><Activity size={15} /> SIGNAL TELEMETRY</span><span className="connection"><i /> STABLE</span></div><div className="metrics"><div><span className="metric-label">LISTENERS</span><strong>{station.listeners}</strong><small>+12.6% <span>↗</span></small></div><div><span className="metric-label">SIGNAL HEALTH</span><strong>{station.signal}<small>%</small></strong><div className="health-bars">{Array.from({ length: 12 }, (_, i) => <i key={i} className={i < 10 + (station.signal % 3) ? 'filled' : ''} />)}</div></div><div><span className="metric-label">AVG. LATENCY</span><strong>42<small>ms</small></strong><small>0.4ms jitter</small></div></div><div className="telemetry-map"><div className="map-grid" /><div className="pulse p1" /><div className="pulse p2" /><div className="pulse p3" /><span className="map-label label-a">NORTH AMERICA</span><span className="map-label label-b">EUROPE</span><span className="map-label label-c">OCEANIA</span><span className="map-caption">REGIONAL MOOD / {station.mood.toUpperCase()}</span></div></div>

        <div className="panel collective"><div className="panel-heading"><span><Sparkles size={15} /> COLLECTIVE STATUS</span><span className="status-live">ORCHESTRATING</span></div><div className="collective-visual"><div className="node-ring ring-one" /><div className="node-ring ring-two" /><div className="node-ring ring-three" />{Array.from({ length: 18 }, (_, i) => <i key={i} style={{ '--angle': `${i * 20}deg`, '--delay': `${i * -.21}s` } as React.CSSProperties} />)}<div className="collective-core"><strong>512</strong><span>MODEL NODES</span></div></div><div className="collective-foot"><div><span>ACTIVE TASK FORCE</span><strong>SONIC / {station.name.toUpperCase()}</strong></div><div className="node-count"><span>SYNC</span><strong>99.98%</strong></div></div></div>

        <div className="panel studio"><div className="panel-heading"><span><SlidersHorizontal size={15} /> STUDIO SNAPSHOT</span><button className="text-button">OPEN FULL STUDIO ↗</button></div><div className="studio-title"><div><span className="track-kicker">LIVE PATCH</span><h3>{station.track}</h3></div><span className="patch-chip">MORPH 68%</span></div><div className="control"><div><span>CUTOFF</span><b>{cutoff}%</b></div><input type="range" min="0" max="100" value={cutoff} onChange={e => setCutoff(Number(e.target.value))} /></div><div className="control"><div><span>DRIVE</span><b>{drive}%</b></div><input type="range" min="0" max="100" value={drive} onChange={e => setDrive(Number(e.target.value))} /></div><div className="control"><div><span>SPACE / GLOW</span><b>{glow}%</b></div><input type="range" min="0" max="100" value={glow} onChange={e => setGlow(Number(e.target.value))} /></div><div className="studio-foot"><span><Mic2 size={14} /> AI PRODUCER NOTES</span><span>“Open the ceiling on the next 16.”</span></div></div>
      </section>

      <section className="bottom-strip"><div className="reaction"><span className="strip-label">LISTENER REACTIONS</span><button onClick={() => setSendReaction('hypnotic')} className={sendReaction === 'hypnotic' ? 'reaction-active' : ''}>◌ HYPNOTIC <b>1,248</b></button><button onClick={() => setSendReaction('deep')} className={sendReaction === 'deep' ? 'reaction-active' : ''}>◒ DEEP <b>802</b></button><button onClick={() => setSendReaction('euphoric')} className={sendReaction === 'euphoric' ? 'reaction-active' : ''}>✦ EUPHORIC <b>2,041</b></button></div><div className="keyboard"><span>SPACE</span> play / pause <span>1—4</span> tune station</div></section>
    </main>
    <footer><span>AETHERIS HYBRID RADIO <b>v0.7.2</b></span><span><Headphones size={13} /> DESIGNED FOR HEADPHONES <span className="footer-divider">/</span> ALL SYSTEMS NOMINAL</span><span>COLLECTIVE UPTIME <b>18d 04h 22m</b></span></footer>
  </div>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
