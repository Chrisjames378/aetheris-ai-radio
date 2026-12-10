import { useEffect, useRef } from 'react';
import { Download } from 'lucide-react';
import { StationGenre, SynthPatch } from '../types/radio';

interface ProceduralCoverArtProps {
  stationId: StationGenre;
  patch: SynthPatch;
  cycleCount?: number;
  size?: 'sm' | 'lg';
  allowDownload?: boolean;
  className?: string;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const GENRE_PALETTES: Record<
  StationGenre,
  { bg0: string; bg1: string; primary: string; secondary: string; glow: string }
> = {
  witchhouse: {
    bg0: '#070609',
    bg1: '#1C0D18',
    primary: '#F59E0B',
    secondary: '#FB7185',
    glow: 'rgba(245, 158, 11, 0.28)',
  },
  wave: {
    bg0: '#060A13',
    bg1: '#0E1C33',
    primary: '#22D3EE',
    secondary: '#F472B6',
    glow: 'rgba(34, 211, 238, 0.28)',
  },
  future_garage: {
    bg0: '#070C0B',
    bg1: '#0D211D',
    primary: '#10B981',
    secondary: '#FBBF24',
    glow: 'rgba(16, 185, 129, 0.28)',
  },
  progressive_trance: {
    bg0: '#090714',
    bg1: '#1B1136',
    primary: '#A78BFA',
    secondary: '#22D3EE',
    glow: 'rgba(167, 139, 250, 0.28)',
  },
};

function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleWaveNorm(wave: SynthPatch['osc1Wave'], t: number): number {
  const phase = ((t % 1) + 1) % 1;
  switch (wave) {
    case 'sine':
      return Math.sin(phase * Math.PI * 2);
    case 'triangle':
      return phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase;
    case 'square':
      return phase < 0.5 ? 0.8 : -0.8;
    case 'sawtooth':
    default:
      return 2 * phase - 1;
  }
}

export function ProceduralCoverArt({
  stationId,
  patch,
  cycleCount,
  size = 'lg',
  allowDownload = false,
  className = '',
}: ProceduralCoverArtProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dim = size === 'sm' ? 112 : 256;
    canvas.width = dim;
    canvas.height = dim;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const palette = GENRE_PALETTES[stationId];
    const seed = hashSeed(`${stationId}:${patch.id}:${patch.title}:${patch.bpm}`);
    const rand = createRng(seed);

    ctx.clearRect(0, 0, dim, dim);

    // 1. Deep Nocturnal Atmospheric Backdrop
    const bgGrad = ctx.createLinearGradient(0, 0, dim, dim);
    bgGrad.addColorStop(0, palette.bg0);
    bgGrad.addColorStop(1, palette.bg1);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, dim, dim);

    // 2. Radial Spectral Core
    const cx = dim * (0.44 + rand() * 0.12);
    const cy = dim * (0.44 + rand() * 0.12);
    const coreGrad = ctx.createRadialGradient(cx, cy, dim * 0.03, cx, cy, dim * 0.56);
    coreGrad.addColorStop(0, palette.glow);
    coreGrad.addColorStop(0.55, 'rgba(255,255,255,0.03)');
    coreGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = coreGrad;
    ctx.fillRect(0, 0, dim, dim);

    // 3. Concentric Harmonic Chord Rings
    const chords = patch.steps.padChords.length > 0 ? patch.steps.padChords : [[0, 2, 4]];
    const ringCount = Math.min(6, Math.max(3, chords.length));
    const maxR = dim * 0.38;
    const tiltAngle = ((patch.detuneCents % 35) / 35) * Math.PI * 0.4;

    for (let i = 0; i < ringCount; i++) {
      const ratio = (i + 1) / ringCount;
      const rx = maxR * ratio;
      const ry = rx * (0.64 + (patch.filterCutoff / 6500) * 0.28);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tiltAngle + i * 0.18);
      ctx.strokeStyle = i % 2 === 0 ? palette.primary : palette.secondary;
      ctx.globalAlpha = 0.24 + (1 - ratio) * 0.42;
      ctx.lineWidth = size === 'sm' ? 1 : 1.4;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 4. 16-Step Radial Groove Dial
    const tickOuter = dim * 0.44;
    for (let s = 0; s < 16; s++) {
      const ang = (s / 16) * Math.PI * 2 - Math.PI / 2;
      const kick = (patch.steps.kick[s] ?? 0) > 0.1;
      const snare = (patch.steps.snare[s] ?? 0) > 0.1;
      const lead = patch.steps.lead[s] !== null;
      const inner = tickOuter - (kick ? dim * 0.085 : lead ? dim * 0.055 : dim * 0.025);

      ctx.save();
      ctx.strokeStyle = kick
        ? palette.primary
        : snare || lead
          ? palette.secondary
          : 'rgba(255,255,255,0.18)';
      ctx.globalAlpha = kick ? 0.92 : snare || lead ? 0.72 : 0.3;
      ctx.lineWidth = kick ? (size === 'sm' ? 1.5 : 2.2) : size === 'sm' ? 0.8 : 1.2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner);
      ctx.lineTo(cx + Math.cos(ang) * tickOuter, cy + Math.sin(ang) * tickOuter);
      ctx.stroke();
      ctx.restore();
    }

    // 5. Dual Oscillator Waveform Horizon Lines
    const drawWave = (wave: SynthPatch['osc1Wave'], color: string, offsetY: number, freqMul: number) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = size === 'sm' ? 1 : 1.5;
      ctx.beginPath();
      const samples = size === 'sm' ? 36 : 72;
      for (let i = 0; i <= samples; i++) {
        const x = (i / samples) * dim;
        const amp = (dim * 0.065) * (0.5 + Math.sin((i / samples) * Math.PI) * 0.75);
        const y = cy + offsetY + sampleWaveNorm(wave, (i / samples) * freqMul + rand() * 0.01) * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };
    drawWave(patch.osc1Wave, palette.primary, -dim * 0.02, 2 + (patch.bpm % 3));
    drawWave(patch.osc2Wave, palette.secondary, dim * 0.03, 3 + (patch.detuneCents % 3));

    // 6. Subtle Vinyl / Analog Dust Speckles
    const dotCount = size === 'sm' ? 18 : 48;
    ctx.fillStyle = '#F1F3F5';
    for (let d = 0; d < dotCount; d++) {
      ctx.globalAlpha = 0.06 + rand() * 0.16;
      ctx.fillRect(rand() * dim, rand() * dim, 1.2, 1.2);
    }
    ctx.globalAlpha = 1;

    // 7. Sleeve Metadata Stamp (Large variant only)
    if (size === 'lg') {
      const noteName = NOTE_NAMES[((patch.rootMidi % 12) + 12) % 12];
      const oct = Math.floor(patch.rootMidi / 12) - 1;
      ctx.fillStyle = 'rgba(241, 243, 245, 0.75)';
      ctx.font = '600 13px monospace';
      ctx.textBaseline = 'top';
      ctx.fillText(`${patch.bpm} BPM · ${noteName}${oct}`, 14, 12);

      if (typeof cycleCount === 'number') {
        ctx.fillStyle = palette.primary;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`C${cycleCount}`, dim - 14, dim - 12);
      }
    }
  }, [stationId, patch, cycleCount, size]);

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `${stationId}-${patch.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className={`relative h-full w-full overflow-hidden ${className}`}>
      <canvas
        ref={canvasRef}
        aria-label={`Procedural cover art for ${patch.title}`}
        className="h-full w-full block object-cover"
      />
      {allowDownload && (
        <button
          type="button"
          onClick={handleDownload}
          title="Export procedural cover artwork (PNG)"
          aria-label="Export procedural cover artwork"
          className="absolute right-1.5 top-1.5 rounded border border-white/15 bg-[#0A0C0F]/80 p-1 text-[#D1D5DB] hover:text-amber-300 transition-colors"
        >
          <Download className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
