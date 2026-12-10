import { useEffect, useRef } from 'react';
import { synthEngine } from '../audio/HybridSynthEngine';
import { StationGenre, SynthPatch } from '../types/radio';
import {
  clonePalette,
  getTargetVisualizerPalette,
  lerpVisualizerPalette,
  rgbaStr,
  rgbMix,
  RgbTuple,
} from '../utils/visualizerPalette';

interface SpectrumVisualizerProps {
  stationId?: StationGenre;
  isAudioActive: boolean;
  isStreamActive?: boolean;
  externalAnalyser?: AnalyserNode | null;
  bpm: number;
  patch?: SynthPatch;
  activeStep?: number;
  activeBar?: number;
}

interface BandDefinition {
  label: string;
  rangeLabel: string;
  minHz: number;
  maxHz: number;
}

const FREQUENCY_BANDS: BandDefinition[] = [
  { label: 'Sub', rangeLabel: '20–90 Hz', minHz: 20, maxHz: 90 },
  { label: 'Bass', rangeLabel: '90–250 Hz', minHz: 90, maxHz: 250 },
  { label: 'Low-Mid', rangeLabel: '250–1k Hz', minHz: 250, maxHz: 1000 },
  { label: 'High-Mid', rangeLabel: '1–4 kHz', minHz: 1000, maxHz: 4000 },
  { label: 'Air', rangeLabel: '4–16 kHz', minHz: 4000, maxHz: 16000 },
];

export function SpectrumVisualizer({
  stationId,
  isAudioActive,
  isStreamActive = false,
  externalAnalyser = null,
  bpm,
  patch,
  activeStep = 0,
  activeBar = 0,
}: SpectrumVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bandBarRefs = useRef<(HTMLDivElement | null)[]>([]);
  const bandPctRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const drawStaticFrameRef = useRef<(() => void) | null>(null);

  const anyAudioPlaying = isAudioActive || isStreamActive;

  const propsRef = useRef({
    stationId,
    isAudioActive,
    isStreamActive,
    externalAnalyser,
    bpm,
    anyAudioPlaying,
  });

  useEffect(() => {
    propsRef.current = {
      stationId,
      isAudioActive,
      isStreamActive,
      externalAnalyser,
      bpm,
      anyAudioPlaying,
    };
    drawStaticFrameRef.current?.();
  }, [stationId, isAudioActive, isStreamActive, externalAnalyser, bpm, anyAudioPlaying]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    let rafId = 0;
    const barCount = 64;
    const smoothBars = new Float32Array(barCount);
    const peaks = new Float32Array(barCount);
    const peakTimers = new Float32Array(barCount);
    const peakVel = new Float32Array(barCount);
    const peakFlash = new Float32Array(barCount);

    let freqData = new Uint8Array(1024);
    let waveData = new Uint8Array(1024);

    const activePalette = clonePalette(
      getTargetVisualizerPalette(
        propsRef.current.stationId,
        propsRef.current.isStreamActive,
        propsRef.current.anyAudioPlaying
      )
    );
    const tempBase: RgbTuple = [0, 0, 0];
    const tempMid: RgbTuple = [0, 0, 0];
    const tempCrest: RgbTuple = [0, 0, 0];
    let lastTime = performance.now();

    const updateBandMeters = (
      bins: Uint8Array,
      sampleRate: number,
      fftSize: number
    ) => {
      const nyquist = sampleRate / 2;
      const binHz = nyquist / (fftSize / 2);

      for (let b = 0; b < FREQUENCY_BANDS.length; b++) {
        const band = FREQUENCY_BANDS[b];
        const startBin = Math.max(1, Math.floor(band.minHz / binHz));
        const endBin = Math.min(
          bins.length - 1,
          Math.max(startBin, Math.ceil(band.maxHz / binHz))
        );

        let sum = 0;
        let maxVal = 0;
        const count = endBin - startBin + 1;
        for (let i = startBin; i <= endBin; i++) {
          const v = bins[i];
          sum += v;
          if (v > maxVal) maxVal = v;
        }
        const avg = count > 0 ? sum / count : 0;
        const energyPct = Math.min(
          100,
          Math.round(((avg * 0.65 + maxVal * 0.35) / 255) * 100)
        );

        const barEl = bandBarRefs.current[b];
        const pctEl = bandPctRefs.current[b];
        if (barEl) {
          barEl.style.transform = `scaleX(${Math.max(0.02, energyPct / 100)})`;
        }
        if (pctEl) {
          pctEl.textContent = `${energyPct}%`;
        }
      }
    };

    const resetBandMeters = () => {
      for (let b = 0; b < FREQUENCY_BANDS.length; b++) {
        const barEl = bandBarRefs.current[b];
        const pctEl = bandPctRefs.current[b];
        if (barEl) barEl.style.transform = 'scaleX(0.02)';
        if (pctEl) pctEl.textContent = '0%';
      }
    };

    const render = () => {
      const now = performance.now();
      const dt = Math.min(0.08, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const props = propsRef.current;
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(300, Math.floor(rect.width * dpr));
      const targetH = Math.max(120, Math.floor(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const w = canvas.width;
      const h = canvas.height;
      const floorY = h * 0.88;
      const maxBarHeight = h * 0.72;

      ctx.clearRect(0, 0, w, h);

      // Subtle atmospheric canvas backdrop gradient
      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, '#090B0F');
      bgGrad.addColorStop(0.84, '#0B0D11');
      bgGrad.addColorStop(1, '#07090C');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Horizontal dB reference lines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1 * dpr;
      for (let i = 1; i < 4; i++) {
        const y = (floorY / 4) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      const analyser =
        props.isStreamActive && props.externalAnalyser
          ? props.externalAnalyser
          : props.isAudioActive
            ? synthEngine.getAnalyser()
            : null;
      const hasLive = Boolean(props.anyAudioPlaying && analyser);

      // Smoothly transition palette colors between stations and playback modes
      const targetPalette = getTargetVisualizerPalette(
        props.stationId,
        props.isStreamActive,
        hasLive
      );
      const colorBlend = prefersReducedMotion ? 1 : 1 - Math.exp(-5.0 * dt);
      lerpVisualizerPalette(activePalette, targetPalette, colorBlend);

      if (hasLive && analyser) {
        if (freqData.length !== analyser.frequencyBinCount) {
          freqData = new Uint8Array(analyser.frequencyBinCount);
        }
        if (waveData.length !== analyser.fftSize) {
          waveData = new Uint8Array(analyser.fftSize);
        }
        analyser.getByteFrequencyData(freqData);
        analyser.getByteTimeDomainData(waveData);
        updateBandMeters(
          freqData,
          analyser.context.sampleRate || synthEngine.getSampleRate(),
          analyser.fftSize
        );

        const barW = w / barCount;
        const bw = Math.max(2 * dpr, barW * 0.66);
        const phaseShift = prefersReducedMotion ? 0 : now * 0.0008;
        const crestPointsX: number[] = [];
        const crestPointsY: number[] = [];

        for (let i = 0; i < barCount; i++) {
          const tBand = i / (barCount - 1);
          const bin = Math.min(
            freqData.length - 1,
            Math.floor(Math.pow(i / barCount, 1.55) * Math.min(440, freqData.length - 1))
          );
          const rawNorm = freqData[bin] / 255;

          // Fast attack, fluid release interpolation
          const smoothRate = rawNorm > smoothBars[i] ? 0.52 : 0.22;
          smoothBars[i] = prefersReducedMotion
            ? rawNorm
            : smoothBars[i] + (rawNorm - smoothBars[i]) * smoothRate;
          const norm = smoothBars[i];

          // Peak hold with dwell timer & accelerating gravity decay
          if (norm >= peaks[i]) {
            peaks[i] = norm;
            peakTimers[i] = 20;
            peakVel[i] = 0;
            peakFlash[i] = Math.min(1, peakFlash[i] + (norm - smoothBars[i] + 0.45));
          } else if (peakTimers[i] > 0) {
            peakTimers[i] -= dt * 60;
            peakFlash[i] = Math.max(0.18, peakFlash[i] * 0.94);
          } else {
            peakVel[i] += 0.00075 * (dt * 60);
            peaks[i] = Math.max(norm, peaks[i] - peakVel[i] * (dt * 60));
            peakFlash[i] = Math.max(0, peakFlash[i] * 0.91);
          }

          const barH = Math.max(2 * dpr, norm * maxBarHeight);
          const x = i * barW + barW * 0.17;
          const y = floorY - barH;

          // Fluid horizontal + vertical spectral color sweep
          const hueDrift = 0.5 + 0.5 * Math.sin(tBand * Math.PI * 1.4 - phaseShift);
          const bandMix = Math.min(1, tBand * 0.72 + hueDrift * 0.28);
          rgbMix(activePalette.base, activePalette.mid, bandMix * 0.65, tempBase);
          rgbMix(activePalette.mid, activePalette.crest, bandMix * 0.8 + norm * 0.2, tempMid);
          rgbMix(activePalette.crest, activePalette.peakCore, Math.min(1, norm * 0.65 + bandMix * 0.35), tempCrest);

          const barGrad = ctx.createLinearGradient(0, floorY, 0, floorY - maxBarHeight);
          barGrad.addColorStop(0, rgbaStr(tempBase, 0.32 + norm * 0.42));
          barGrad.addColorStop(0.52, rgbaStr(tempMid, 0.62 + norm * 0.32));
          barGrad.addColorStop(1, rgbaStr(tempCrest, 0.94));

          ctx.fillStyle = barGrad;
          ctx.fillRect(x, y, bw, barH);

          // Subtle mirrored floor reflection beneath the baseline
          const reflH = Math.min(h - floorY - 1 * dpr, barH * 0.22);
          if (reflH > 1) {
            const reflGrad = ctx.createLinearGradient(0, floorY, 0, floorY + reflH);
            reflGrad.addColorStop(0, rgbaStr(tempMid, 0.22 * norm));
            reflGrad.addColorStop(1, rgbaStr(tempBase, 0));
            ctx.fillStyle = reflGrad;
            ctx.fillRect(x, floorY + 1 * dpr, bw, reflH);
          }

          // Trailing wake between active bar top and held peak indicator
          const peakH = peaks[i] * maxBarHeight;
          const peakY = floorY - Math.max(3 * dpr, peakH);
          if (peaks[i] > 0.04) {
            crestPointsX.push(x + bw * 0.5);
            crestPointsY.push(peakY);

            if (y - peakY > 3 * dpr) {
              const wakeGrad = ctx.createLinearGradient(0, peakY, 0, y);
              wakeGrad.addColorStop(0, rgbaStr(activePalette.peakGlow, 0.26 + peakFlash[i] * 0.24));
              wakeGrad.addColorStop(1, rgbaStr(activePalette.base, 0));
              ctx.fillStyle = wakeGrad;
              ctx.fillRect(x + bw * 0.15, peakY + 2 * dpr, bw * 0.7, y - peakY - 2 * dpr);
            }
          }
        }

        // Soft glowing peak-hold envelope contour connecting active peak caps
        if (crestPointsX.length > 2) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(crestPointsX[0], crestPointsY[0]);
          for (let k = 1; k < crestPointsX.length; k++) {
            const xc = (crestPointsX[k - 1] + crestPointsX[k]) * 0.5;
            const yc = (crestPointsY[k - 1] + crestPointsY[k]) * 0.5;
            ctx.quadraticCurveTo(crestPointsX[k - 1], crestPointsY[k - 1], xc, yc);
          }
          ctx.lineTo(crestPointsX[crestPointsX.length - 1], crestPointsY[crestPointsY.length - 1]);
          ctx.strokeStyle = rgbaStr(activePalette.peakGlow, 0.28);
          ctx.lineWidth = 1.2 * dpr;
          ctx.shadowColor = rgbaStr(activePalette.peakGlow, 0.55);
          ctx.shadowBlur = 6 * dpr;
          ctx.stroke();
          ctx.restore();
        }

        // Draw glowing peak hold caps in a dedicated pass for crisp layered bloom
        ctx.save();
        for (let i = 0; i < barCount; i++) {
          if (peaks[i] <= 0.04) continue;
          const x = i * barW + barW * 0.17;
          const peakY = floorY - Math.max(3 * dpr, peaks[i] * maxBarHeight);
          const glowStrength = 0.45 + peaks[i] * 0.35 + peakFlash[i] * 0.2;

          ctx.shadowColor = rgbaStr(activePalette.peakGlow, Math.min(1, glowStrength));
          ctx.shadowBlur = (6 + peakFlash[i] * 9) * dpr;
          ctx.fillStyle = rgbaStr(activePalette.peakCore, 0.78 + peakFlash[i] * 0.22);
          ctx.fillRect(x, peakY, bw, Math.max(2, 2.1 * dpr));
        }
        ctx.restore();

        // Luminous time-domain waveform overlay with fluid gradient fill
        const sliceCount = Math.min(256, Math.floor(waveData.length / 4));
        const sliceW = w / Math.max(1, sliceCount - 1);
        const waveMidY = h * 0.34;
        const waveAmp = h * 0.23;

        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < sliceCount; i++) {
          const v = waveData[i * 4] / 128.0 - 1.0;
          const y = waveMidY + v * waveAmp;
          const x = i * sliceW;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }

        // Gradient under-fill along wave envelope
        ctx.lineTo(w, floorY);
        ctx.lineTo(0, floorY);
        ctx.closePath();
        const waveAreaGrad = ctx.createLinearGradient(0, waveMidY - waveAmp, 0, floorY);
        waveAreaGrad.addColorStop(0, rgbaStr(activePalette.waveFill, 0.16));
        waveAreaGrad.addColorStop(1, rgbaStr(activePalette.waveFill, 0));
        ctx.fillStyle = waveAreaGrad;
        ctx.fill();

        // Glowing top waveform stroke
        ctx.beginPath();
        for (let i = 0; i < sliceCount; i++) {
          const v = waveData[i * 4] / 128.0 - 1.0;
          const y = waveMidY + v * waveAmp;
          const x = i * sliceW;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        const waveStrokeGrad = ctx.createLinearGradient(0, 0, w, 0);
        waveStrokeGrad.addColorStop(0, rgbaStr(activePalette.mid, 0.82));
        waveStrokeGrad.addColorStop(0.5, rgbaStr(activePalette.wave, 0.95));
        waveStrokeGrad.addColorStop(1, rgbaStr(activePalette.crest, 0.88));
        ctx.strokeStyle = waveStrokeGrad;
        ctx.lineWidth = 1.65 * dpr;
        ctx.shadowColor = rgbaStr(activePalette.peakGlow, 0.55);
        ctx.shadowBlur = 7 * dpr;
        ctx.stroke();
        ctx.restore();
      } else {
        resetBandMeters();
        const t = prefersReducedMotion ? 0 : now * 0.001 * (props.bpm / 60);
        const standbyGrad = ctx.createLinearGradient(0, 0, w, 0);
        standbyGrad.addColorStop(0, rgbaStr(activePalette.base, 0.25));
        standbyGrad.addColorStop(0.5, rgbaStr(activePalette.crest, 0.5));
        standbyGrad.addColorStop(1, rgbaStr(activePalette.mid, 0.28));

        ctx.save();
        ctx.strokeStyle = standbyGrad;
        ctx.lineWidth = 1.4 * dpr;
        ctx.shadowColor = rgbaStr(activePalette.peakGlow, 0.25);
        ctx.shadowBlur = 5 * dpr;
        ctx.beginPath();
        for (let i = 0; i <= 120; i++) {
          const x = (i / 120) * w;
          const y =
            h * 0.52 +
            Math.sin(i * 0.14 + t) * (3.2 * dpr) +
            Math.sin(i * 0.05 - t * 0.7) * (2.2 * dpr);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }

      if (!prefersReducedMotion) {
        rafId = requestAnimationFrame(render);
      }
    };

    drawStaticFrameRef.current = prefersReducedMotion ? render : null;
    render();

    return () => {
      drawStaticFrameRef.current = null;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  const stepIdx = ((activeStep % 16) + 16) % 16;
  const barIdx = ((activeBar % 4) + 4) % 4;
  const stemTracks = patch
    ? [
        {
          name: 'Kick',
          active: anyAudioPlaying && (patch.steps.kick[stepIdx] ?? 0) > 0.05,
          level: Math.round((patch.steps.kick[stepIdx] ?? 0) * 100),
          detail: `${patch.steps.kick.filter((v) => v > 0.05).length}/16 hits`,
        },
        {
          name: 'Snare',
          active: anyAudioPlaying && (patch.steps.snare[stepIdx] ?? 0) > 0.05,
          level: Math.round((patch.steps.snare[stepIdx] ?? 0) * 100),
          detail: `${patch.steps.snare.filter((v) => v > 0.05).length}/16 hits`,
        },
        {
          name: 'Hat',
          active: anyAudioPlaying && (patch.steps.hat[stepIdx] ?? 0) > 0.05,
          level: Math.round((patch.steps.hat[stepIdx] ?? 0) * 100),
          detail: `${patch.steps.hat.filter((v) => v > 0.05).length}/16 hits`,
        },
        {
          name: 'Bass',
          active: anyAudioPlaying && patch.steps.bass[stepIdx] !== null,
          level: patch.steps.bass[stepIdx] !== null ? 88 : 18,
          detail:
            patch.steps.bass[stepIdx] !== null
              ? `deg +${patch.steps.bass[stepIdx]}`
              : `${Math.round(patch.subLevel * 100)}% sub`,
        },
        {
          name: 'Lead',
          active: anyAudioPlaying && patch.steps.lead[stepIdx] !== null,
          level: patch.steps.lead[stepIdx] !== null ? 92 : 15,
          detail:
            patch.steps.lead[stepIdx] !== null
              ? `deg +${patch.steps.lead[stepIdx]}`
              : `${patch.osc1Wave}/${patch.osc2Wave}`,
        },
        {
          name: 'Pad',
          active: anyAudioPlaying && Boolean(patch.steps.padChords?.[barIdx]?.length),
          level: 72,
          detail: patch.steps.padChords?.[barIdx]?.length
            ? `chord [${patch.steps.padChords[barIdx].join(',')}]`
            : 'ambient',
        },
      ]
    : [];

  return (
    <div className="space-y-2.5">
      <div className="relative h-44 w-full overflow-hidden rounded-md border border-white/8 bg-[#0B0D11]">
        <canvas
          ref={canvasRef}
          className="block h-full w-full"
          aria-label="Real-time audio spectrum and waveform analyzer"
        />
        {!anyAudioPlaying && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-4 text-center">
            <span className="text-xs font-medium text-[#8B949E]">
              Start Station Audio or Listen to Live Endpoint to visualize real-time frequencies
            </span>
          </div>
        )}
      </div>

      {/* Calibrated 5-Band Frequency Meter Strip */}
      <div
        className="grid grid-cols-5 gap-2.5 rounded-md border border-white/8 bg-[#0B0D11] px-3 py-2.5"
        aria-label="Real-time frequency band levels"
      >
        {FREQUENCY_BANDS.map((band, idx) => (
          <div key={band.label} className="min-w-0">
            <div className="flex items-baseline justify-between gap-1 text-[11px]">
              <span className="font-medium text-[#D1D5DB] truncate">
                {band.label}
              </span>
              <span
                ref={(el) => {
                  bandPctRefs.current[idx] = el;
                }}
                className="font-mono text-[#8B949E] tabular-nums"
              >
                0%
              </span>
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-[2px] bg-white/8">
              <div
                ref={(el) => {
                  bandBarRefs.current[idx] = el;
                }}
                style={{ transform: 'scaleX(0.02)', transformOrigin: 'left' }}
                className={`h-full w-full transition-transform duration-75 ${
                  isStreamActive
                    ? 'bg-gradient-to-r from-emerald-500 via-teal-400 to-sky-400'
                    : 'bg-gradient-to-r from-amber-500 via-amber-400 to-rose-400'
                }`}
              />
            </div>
            <div className="mt-1 font-mono text-[10px] text-[#6E7781] truncate">
              {band.rangeLabel}
            </div>
          </div>
        ))}
      </div>

      {/* Live Custom Synth Track Stem Activity Strip */}
      {stemTracks.length > 0 && (
        <div
          className="grid grid-cols-3 gap-2 rounded-md border border-white/8 bg-[#0B0D11] px-3 py-2 sm:grid-cols-6"
          aria-label="Custom synth track layer telemetry"
        >
          {stemTracks.map((track) => (
            <div key={track.name} className="min-w-0">
              <div className="flex items-center justify-between gap-1 text-[11px]">
                <span
                  className={`font-medium transition-colors ${
                    track.active ? 'text-[#F1F3F5]' : 'text-[#8B949E]'
                  }`}
                >
                  {track.name}
                </span>
                <span className="font-mono text-[10px] text-[#6E7781] tabular-nums">
                  {track.active ? 'ON' : '--'}
                </span>
              </div>
              <div className="mt-1 h-1 w-full overflow-hidden rounded-[2px] bg-white/6">
                <div
                  className={`h-full transition-all duration-75 ${
                    track.active
                      ? isStreamActive
                        ? 'bg-gradient-to-r from-emerald-400 to-sky-400'
                        : 'bg-gradient-to-r from-amber-400 to-rose-400'
                      : 'bg-white/15'
                  }`}
                  style={{ width: `${track.active ? Math.max(25, track.level) : 10}%` }}
                />
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-[#6E7781]">
                {track.detail}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
