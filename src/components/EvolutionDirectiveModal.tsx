import { FormEvent, useEffect, useState } from 'react';
import { RefreshCw, Sparkles, X } from 'lucide-react';
import { StationGenre } from '../types/radio';

export interface SonicMoodSuggestion {
  id: string;
  label: string;
  tag: string;
  prompt: string;
}

export const STATION_MOOD_SUGGESTIONS: Record<StationGenre, SonicMoodSuggestion[]> = {
  witchhouse: [
    {
      id: 'wh-cathedral',
      label: 'Sub-Zero Cathedral Reese',
      tag: 'Heavy / Dark',
      prompt:
        'Anchor a cavernous 32-cent detuned reese sub-bass with gated hall snare reverb and Phrygian minor choir tension.',
    },
    {
      id: 'wh-ritual',
      label: 'Industrial Tape Decay',
      tag: 'Gritty / Analog',
      prompt:
        'Push analog drive saturation with sparse half-time kick weight, eerie dissonant lead bells, and slow low-pass sweep.',
    },
    {
      id: 'wh-crypt',
      label: 'Nocturnal Mist Suspension',
      tag: 'Hypnotic / Deep',
      prompt:
        'Reduce percussive clutter into a hypnotic minimal pocket with deep stereo reverb pads and orbiting haunting lead notes.',
    },
    {
      id: 'wh-prism',
      label: 'Obsidian Polyrhythm',
      tag: 'Kinetic / Tension',
      prompt:
        'Introduce rapid triplet hi-hat rolls over a sub-harmonic drone while hosts explore nocturnal electronic architecture.',
    },
  ],
  wave: [
    {
      id: 'wv-horizon',
      label: 'Glacial Supersaw Horizon',
      tag: 'Wide / Emotional',
      prompt:
        'Expand wide 28-cent stereo supersaw leads with shimmering F minor ninth pad voicings and long dotted-eighth delay.',
    },
    {
      id: 'wv-808',
      label: 'Midnight 808 Glide',
      tag: 'Sub / Impact',
      prompt:
        'Prioritize deep gliding 808 sub bass, crisp trap hat rolls, and bittersweet melancholic lead motifs.',
    },
    {
      id: 'wv-neon',
      label: 'Analog VHS Memory',
      tag: 'Nostalgic / Warm',
      prompt:
        'Soften filter cutoff resonance for warm tape-saturated pads and delicate echoing synthwave arpeggios.',
    },
    {
      id: 'wv-orbit',
      label: '3D Orbital Starlight',
      tag: 'Spatial / HRTF',
      prompt:
        'Orbit the lead synthesizer in a wide 3D HRTF figure-eight trajectory above a rock-solid mono sub foundation.',
    },
  ],
  future_garage: [
    {
      id: 'fg-rainlight',
      label: 'Rainlight 2-Step Shuffle',
      tag: 'Swung / Intimate',
      prompt:
        'Dial in 21% 2-step micro-swing with ghosted rimshot snares, rain texture floor, and warm Dorian chord stabs.',
    },
    {
      id: 'fg-pirate',
      label: 'London Night-Bus Dub',
      tag: 'Sub / Vinyl',
      prompt:
        'Deepen warm sine sub bass under dusty vinyl ambience and sparse melancholic vocal-like lead phrases.',
    },
    {
      id: 'fg-glass',
      label: 'Crystal Pluck Syncopation',
      tag: 'Melodic / Delicate',
      prompt:
        'Highlight syncopated bell-like triangle plucks with stereo delay trails and understated percussive swing.',
    },
    {
      id: 'fg-echo',
      label: 'Submerged Resonance Sweep',
      tag: 'LFO / Atmospheric',
      prompt:
        'Modulate bandpass filter resonance gently across 4 bars while keeping the 2-step kick pocket tight.',
    },
  ],
  progressive_trance: [
    {
      id: 'pt-ascent',
      label: 'Dawn Vector Filter Ascent',
      tag: 'Uplifting / Driving',
      prompt:
        'Build an uplifting 4-bar filter cutoff ramp over a tight 4-on-the-floor kick and rolling 16th-note octave bass.',
    },
    {
      id: 'pt-acid',
      label: 'Hypnotic 303 Acid Lift',
      tag: 'Resonant / Acid',
      prompt:
        'Increase filter resonance and LFO modulation depth for a squelchy acid counter-melody locked with 3/8 stereo echoes.',
    },
    {
      id: 'pt-cosmic',
      label: 'Aetheric Harmonic Arp',
      tag: 'Euphoric / Wide',
      prompt:
        'Craft soaring ascending minor arpeggio voicings with lush hall reverb and orbiting 3D spatial pad layers.',
    },
    {
      id: 'pt-deep',
      label: 'Deep Tunnel Groove',
      tag: 'Minimal / Hypnotic',
      prompt:
        'Strip back high frequencies for a deep progressive club groove focused on sub pulse, crisp offbeat hats, and subtle tension.',
    },
  ],
};

export const CROSS_SWARM_MODIFIERS: SonicMoodSuggestion[] = [
  {
    id: 'mod-spatial',
    label: '3D HRTF Spatial Orbit',
    tag: 'Spatial',
    prompt: 'Animate lead and pad stems in wide 3D HRTF orbits while locking drums and bass dead-center.',
  },
  {
    id: 'mod-sub',
    label: 'Sub-Harmonic Weight',
    tag: 'Low-End',
    prompt: 'Maximize clean sub-oscillator headroom and tighten low-end phase coherence.',
  },
  {
    id: 'mod-filter',
    label: '4-Bar Filter Surge',
    tag: 'Automation',
    prompt: 'Sculpt a dramatic 4-bar cutoff and LFO depth swell peaking in Bar 3.',
  },
  {
    id: 'mod-dub',
    label: 'Minimalist Dub Space',
    tag: 'Sparse',
    prompt: 'Create breathing room with sparser note density and lush feedback delay tails.',
  },
];

interface EvolutionDirectiveModalProps {
  isOpen: boolean;
  onClose: () => void;
  stationId: StationGenre;
  onSelectStation?: (stationId: StationGenre) => void;
  stationNames: Record<StationGenre, string>;
  initialDirective?: string;
  isSynthesizing?: boolean;
  onSubmitEvolution: (
    stationId: StationGenre,
    directive: string | undefined,
    consensusThreshold: number
  ) => Promise<void>;
}

const STATIONS: StationGenre[] = [
  'witchhouse',
  'wave',
  'future_garage',
  'progressive_trance',
];

export function EvolutionDirectiveModal({
  isOpen,
  onClose,
  stationId,
  onSelectStation,
  stationNames,
  initialDirective = '',
  isSynthesizing = false,
  onSubmitEvolution,
}: EvolutionDirectiveModalProps) {
  const [targetStation, setTargetStation] = useState<StationGenre>(stationId);
  const [directive, setDirective] = useState(initialDirective);
  const [quorum, setQuorum] = useState<number>(0.8);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setTargetStation(stationId);
      setDirective(initialDirective);
    }
  }, [isOpen, stationId, initialDirective]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const stationMoods = STATION_MOOD_SUGGESTIONS[targetStation];

  const handleApplySuggestion = (prompt: string) => {
    setDirective(prompt);
  };

  const handleAppendModifier = (prompt: string) => {
    setDirective((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return prompt;
      if (trimmed.includes(prompt)) return trimmed;
      return `${trimmed} ${prompt}`;
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || isSynthesizing) return;
    setSubmitting(true);
    try {
      await onSubmitEvolution(
        targetStation,
        directive.trim() || undefined,
        quorum
      );
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="evolution-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-lg border border-white/12 bg-[#111419] p-5 sm:p-6 shadow-2xl max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/8 pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-amber-400">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>512-Model Swarm Evolution Directive</span>
            </div>
            <h2
              id="evolution-modal-title"
              className="mt-1 font-display text-lg font-semibold text-[#F1F3F5]"
            >
              Direct Sonic Mood & Quorum Consensus
            </h2>
            <p className="mt-0.5 text-xs text-[#8B949E]">
              Pick a quick-action sonic mood or enter a custom prompt to steer Gemini 4 Hydrogen XHIGH & the 6-cluster swarm.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close evolution modal"
            className="rounded p-1.5 text-[#8B949E] hover:bg-white/8 hover:text-[#F1F3F5]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-5">
          {/* Station & Quorum Row */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="modal-station-select"
                className="block text-xs font-medium text-[#9CA3AF]"
              >
                Target Station
              </label>
              <select
                id="modal-station-select"
                value={targetStation}
                onChange={(e) => {
                  const next = e.target.value as StationGenre;
                  setTargetStation(next);
                  onSelectStation?.(next);
                }}
                className="mt-1 w-full rounded-md border border-white/12 bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] focus:border-amber-500 focus:outline-none"
              >
                {STATIONS.map((id) => (
                  <option key={id} value={id}>
                    {stationNames[id]} ({id.replace('_', ' ')})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="block text-xs font-medium text-[#9CA3AF]">
                Swarm Consensus Quorum
              </span>
              <div
                role="group"
                aria-label="Select swarm quorum threshold"
                className="mt-1 grid grid-cols-3 gap-1 rounded-md border border-white/12 bg-[#0B0D11] p-1"
              >
                {([0.75, 0.8, 0.85] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setQuorum(t)}
                    className={`rounded py-1.5 font-mono text-xs tabular-nums transition-colors ${
                      quorum === t
                        ? 'bg-[#1D222B] text-amber-300'
                        : 'text-[#8B949E] hover:text-[#F1F3F5]'
                    }`}
                  >
                    {Math.round(t * 100)}%
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Quick-Action Sonic Mood Suggestion Picker */}
          <div>
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[#D1D5DB]">
                Quick-Action Sonic Moods ({targetStation.replace('_', ' ')})
              </span>
              <span className="text-[11px] text-[#6E7781]">
                Click a mood to load prompt
              </span>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {stationMoods.map((mood) => {
                const selected = directive.trim() === mood.prompt;
                return (
                  <button
                    key={mood.id}
                    type="button"
                    onClick={() => handleApplySuggestion(mood.prompt)}
                    className={`rounded-md border p-3 text-left transition-colors ${
                      selected
                        ? 'border-amber-500/60 bg-amber-500/12'
                        : 'border-white/8 bg-[#0B0D11] hover:border-white/20 hover:bg-[#151921]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#F1F3F5]">
                        {mood.label}
                      </span>
                      <span className="font-mono text-[10px] text-amber-400">
                        {mood.tag}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[#8B949E]">
                      {mood.prompt}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cross-Swarm Spatial & Dynamic Modifiers */}
          <div>
            <div className="text-xs font-medium text-[#9CA3AF]">
              Append Spatial / Mastering Modifiers
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {CROSS_SWARM_MODIFIERS.map((mod) => (
                <button
                  key={mod.id}
                  type="button"
                  onClick={() => handleAppendModifier(mod.prompt)}
                  className="rounded border border-white/10 bg-[#0B0D11] px-2.5 py-1.5 text-xs text-[#D1D5DB] hover:border-amber-500/40 hover:text-amber-300 transition-colors whitespace-nowrap"
                >
                  + {mod.label}
                </button>
              ))}
            </div>
          </div>

          {/* Directive Textarea */}
          <div>
            <label
              htmlFor="evolution-modal-directive"
              className="block text-xs font-medium text-[#9CA3AF]"
            >
              Swarm Evolution Directive
            </label>
            <textarea
              id="evolution-modal-directive"
              rows={3}
              value={directive}
              onChange={(e) => setDirective(e.target.value)}
              maxLength={360}
              placeholder="Select a quick-action sonic mood above or describe your own target sound, groove, or radio topic..."
              className="mt-1.5 w-full rounded-md border border-white/12 bg-[#0B0D11] px-3 py-2 text-sm text-[#F1F3F5] placeholder-[#6E7781] focus:border-amber-500 focus:outline-none"
            />
          </div>

          {/* Footer Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/8 pt-4">
            <button
              type="button"
              onClick={() => setDirective('')}
              className="text-xs text-[#8B949E] hover:text-[#F1F3F5]"
            >
              Clear Prompt
            </button>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-white/12 bg-[#171B22] px-4 py-2 text-xs font-medium text-[#D1D5DB] hover:bg-[#1E242E]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || isSynthesizing}
                className="inline-flex items-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0A0C0F] hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    submitting || isSynthesizing ? 'animate-spin' : ''
                  }`}
                  aria-hidden="true"
                />
                <span>
                  {submitting || isSynthesizing
                    ? 'Converging Swarm...'
                    : 'Launch Swarm Evolution'}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
