import { useEffect, useState } from 'react';
import { Keyboard, Radio, RefreshCw, ShieldAlert, Sliders, X } from 'lucide-react';
import { synthEngine } from '../audio/HybridSynthEngine';
import { MidiCcTarget, MidiStateSnapshot } from '../types/radio';

interface MidiControllerModalProps {
  isOpen: boolean;
  onClose: () => void;
  stationName: string;
  patchTitle: string;
}

const CC_TARGETS: { id: MidiCcTarget; label: string; defaultCc: number }[] = [
  { id: 'filterCutoff', label: 'Filter Cutoff (Hz)', defaultCc: 74 },
  { id: 'filterResonance', label: 'Resonance (Q)', defaultCc: 71 },
  { id: 'wavetableIndex', label: 'Wavetable Morph', defaultCc: 70 },
  { id: 'lfoDepth', label: 'LFO Sweep Depth', defaultCc: 1 },
  { id: 'stereoPan', label: 'Stereo Pan', defaultCc: 10 },
  { id: 'drive', label: 'Analog Saturation', defaultCc: 76 },
];

const AUDITION_KEYS: { midi: number; label: string; isSharp: boolean }[] = [
  { midi: 48, label: 'C3', isSharp: false },
  { midi: 49, label: 'C#3', isSharp: true },
  { midi: 50, label: 'D3', isSharp: false },
  { midi: 51, label: 'D#3', isSharp: true },
  { midi: 52, label: 'E3', isSharp: false },
  { midi: 53, label: 'F3', isSharp: false },
  { midi: 54, label: 'F#3', isSharp: true },
  { midi: 55, label: 'G3', isSharp: false },
  { midi: 56, label: 'G#3', isSharp: true },
  { midi: 57, label: 'A3', isSharp: false },
  { midi: 58, label: 'A#3', isSharp: true },
  { midi: 59, label: 'B3', isSharp: false },
  { midi: 60, label: 'C4', isSharp: false },
  { midi: 61, label: 'C#4', isSharp: true },
  { midi: 62, label: 'D4', isSharp: false },
  { midi: 63, label: 'D#4', isSharp: true },
  { midi: 64, label: 'E4', isSharp: false },
  { midi: 65, label: 'F4', isSharp: false },
  { midi: 66, label: 'F#4', isSharp: true },
  { midi: 67, label: 'G4', isSharp: false },
  { midi: 68, label: 'G#4', isSharp: true },
  { midi: 69, label: 'A4', isSharp: false },
  { midi: 70, label: 'A#4', isSharp: true },
  { midi: 71, label: 'B4', isSharp: false },
];

export function MidiControllerModal({
  isOpen,
  onClose,
  stationName,
  patchTitle,
}: MidiControllerModalProps) {
  const [midi, setMidi] = useState<MidiStateSnapshot>(() =>
    synthEngine.getMidiSnapshot()
  );
  const [isRequesting, setIsRequesting] = useState(false);

  useEffect(() => {
    const unsub = synthEngine.subscribeMidi(setMidi);
    return unsub;
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleConnectMidi = async () => {
    setIsRequesting(true);
    try {
      await synthEngine.requestMidiAccess();
    } finally {
      setIsRequesting(false);
    }
  };

  const ccForTarget = (target: MidiCcTarget): number | null => {
    const found = Object.entries(midi.ccMappings).find(
      ([, mapped]) => mapped === target
    );
    return found ? Number(found[0]) : null;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Web MIDI Controller Rack"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-lg border border-white/14 bg-[#0F1318] p-5 sm:p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-white/8 pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-400">
              <Keyboard className="h-4 w-4" aria-hidden="true" />
              <span>Web MIDI Hardware Synthesizer Interface</span>
            </div>
            <h2 className="mt-1 font-display text-lg font-semibold text-[#F1F3F5]">
              External MIDI Keyboard & CC Learn Matrix
            </h2>
            <p className="mt-0.5 text-xs text-[#8B949E]">
              Routing live polyphonic MIDI notes, Sustain (CC64), Pitch Bend, and CC knobs through{' '}
              <span className="text-[#D1D5DB]">{stationName}</span> · {patchTitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close MIDI Controller modal"
            className="rounded p-1.5 text-[#8B949E] hover:bg-white/10 hover:text-[#F1F3F5]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Connection & Device Controls */}
        <div className="grid grid-cols-1 gap-3 rounded-md border border-white/8 bg-[#0B0D11] p-4 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label
              htmlFor="midi-input-select"
              className="block text-[11px] font-medium text-[#8B949E]"
            >
              MIDI Input Device ({midi.inputs.length} detected)
            </label>
            <select
              id="midi-input-select"
              value={midi.selectedInputId}
              onChange={(e) => synthEngine.setMidiInput(e.target.value)}
              className="mt-1.5 w-full rounded border border-white/12 bg-[#14181F] px-2.5 py-1.5 text-xs text-[#F1F3F5] focus:border-amber-500 focus:outline-none"
            >
              <option value="all">All Connected MIDI Devices</option>
              {midi.inputs.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name} ({dev.manufacturer})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="midi-channel-select"
              className="block text-[11px] font-medium text-[#8B949E]"
            >
              MIDI Channel Filter
            </label>
            <select
              id="midi-channel-select"
              value={midi.channelFilter}
              onChange={(e) => synthEngine.setMidiChannelFilter(Number(e.target.value))}
              className="mt-1.5 w-full rounded border border-white/12 bg-[#14181F] px-2.5 py-1.5 font-mono text-xs text-[#F1F3F5] focus:border-amber-500 focus:outline-none"
            >
              <option value={0}>Omni (All 1–16)</option>
              {Array.from({ length: 16 }, (_, idx) => idx + 1).map((ch) => (
                <option key={ch} value={ch}>
                  Channel {ch}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col justify-end gap-1.5">
            <button
              type="button"
              disabled={isRequesting}
              onClick={() => void handleConnectMidi()}
              className="inline-flex items-center justify-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0A0C0F] hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRequesting ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>
                {midi.permissionState === 'granted' ? 'Rescan Ports' : 'Connect MIDI'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => synthEngine.panicMidi()}
              className="inline-flex items-center justify-center gap-1.5 rounded border border-white/12 bg-[#171B22] px-3 py-1 text-[11px] font-medium text-[#D1D5DB] hover:border-red-400/50 hover:text-red-300 whitespace-nowrap"
            >
              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
              <span>MIDI Panic / Stop Notes</span>
            </button>
          </div>
        </div>

        {midi.error && (
          <div className="rounded border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
            {midi.error} — You can still play and audition patches immediately using the 2-octave keyboard below.
          </div>
        )}

        {/* Real-Time MIDI Telemetry Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 font-mono text-xs">
          <div className="rounded border border-white/8 bg-[#0B0D11] px-3 py-2">
            <div className="text-[10px] text-[#6E7781]">Web MIDI Status</div>
            <div className="mt-0.5 font-semibold text-[#F1F3F5] capitalize">
              {midi.permissionState}
            </div>
          </div>
          <div className="rounded border border-white/8 bg-[#0B0D11] px-3 py-2">
            <div className="text-[10px] text-[#6E7781]">Active Voices</div>
            <div className="mt-0.5 font-semibold text-amber-300 tabular-nums">
              {midi.activeNotes.length} notes
            </div>
          </div>
          <div className="rounded border border-white/8 bg-[#0B0D11] px-3 py-2">
            <div className="text-[10px] text-[#6E7781]">Sustain (CC64)</div>
            <div className="mt-0.5 font-semibold text-[#F1F3F5]">
              {midi.sustainDown ? 'Engaged' : 'Released'}
            </div>
          </div>
          <div className="rounded border border-white/8 bg-[#0B0D11] px-3 py-2">
            <div className="text-[10px] text-[#6E7781]">Pitch Bend</div>
            <div className="mt-0.5 font-semibold text-sky-300 tabular-nums">
              {midi.pitchBendSemitones >= 0 ? '+' : ''}
              {midi.pitchBendSemitones.toFixed(2)} st
            </div>
          </div>
        </div>

        {/* CC Learn Matrix & Event Monitor */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-md border border-white/8 bg-[#0B0D11] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F3F5]">
                <Sliders className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <span>Hardware CC Routing & Learn</span>
              </div>
              {midi.learningTarget && (
                <button
                  type="button"
                  onClick={() => synthEngine.setMidiLearnTarget(null)}
                  className="text-[11px] font-mono text-amber-300 underline"
                >
                  Cancel Learn
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              {CC_TARGETS.map((item) => {
                const mappedCc = ccForTarget(item.id) ?? item.defaultCc;
                const isLearning = midi.learningTarget === item.id;
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded border border-white/6 bg-[#12161D] px-2.5 py-1.5 text-xs"
                  >
                    <span className="text-[#D1D5DB]">{item.label}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[11px] text-amber-300 tabular-nums">
                        CC #{mappedCc}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          synthEngine.setMidiLearnTarget(isLearning ? null : item.id)
                        }
                        className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                          isLearning
                            ? 'bg-amber-500 text-[#0A0C0F]'
                            : 'border border-white/12 bg-[#0B0D11] text-[#9CA3AF] hover:text-[#F1F3F5]'
                        }`}
                      >
                        {isLearning ? 'Move Knob…' : 'Learn'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-md border border-white/8 bg-[#0B0D11] p-3.5 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F3F5]">
              <Radio className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              <span>Incoming MIDI Telemetry Log</span>
            </div>
            {midi.recentEvents.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#6E7781]">
                Play a note or move a MIDI CC knob to inspect real-time MIDI events.
              </div>
            ) : (
              <div className="max-h-44 space-y-1 overflow-y-auto font-mono text-[11px]">
                {midi.recentEvents.map((evt) => (
                  <div
                    key={evt.id}
                    className="flex items-center justify-between rounded bg-[#12161D] px-2.5 py-1 text-[#D1D5DB]"
                  >
                    <span>{evt.label}</span>
                    <span className="text-[#6E7781] tabular-nums">
                      CH {evt.channel} · {evt.value}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Playable 2-Octave Audition Keyboard */}
        <div className="rounded-md border border-white/8 bg-[#0B0D11] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-[#F1F3F5]">
              Live Polyphonic Patch Audition Keyboard (C3–B4)
            </span>
            <span className="font-mono text-[11px] text-[#8B949E]">
              Click & hold keys to trigger active wavetable + LFO matrix voices
            </span>
          </div>

          <div className="grid grid-cols-12 gap-1 sm:grid-cols-24">
            {AUDITION_KEYS.map((k) => {
              const active = midi.activeNotes.includes(k.midi);
              return (
                <button
                  key={k.midi}
                  type="button"
                  onPointerDown={() => synthEngine.triggerMidiNoteOn(k.midi, 0.88, 1)}
                  onPointerUp={() => synthEngine.triggerMidiNoteOff(k.midi)}
                  onPointerLeave={() => {
                    if (active) synthEngine.triggerMidiNoteOff(k.midi);
                  }}
                  className={`flex h-16 flex-col items-center justify-end rounded-sm border pb-1.5 font-mono text-[9px] transition-colors select-none ${
                    active
                      ? 'border-amber-300 bg-amber-500 text-[#0A0C0F] font-bold'
                      : k.isSharp
                        ? 'border-white/10 bg-[#171B22] text-[#9CA3AF] hover:border-amber-500/40'
                        : 'border-white/15 bg-[#222834] text-[#F1F3F5] hover:border-amber-500/50'
                  }`}
                >
                  <span>{k.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
