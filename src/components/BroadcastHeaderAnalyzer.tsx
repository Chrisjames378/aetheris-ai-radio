import { useEffect, useRef } from 'react';
import { Activity, Volume2 } from 'lucide-react';
import { synthEngine } from '../audio/HybridSynthEngine';
import { StationState, SwarmArchitectureSummary, VisualizerMode } from '../types/radio';
import {
  clonePalette,
  getTargetVisualizerPalette,
  lerpVisualizerPalette,
  rgbaStr,
  rgbMix,
  RgbTuple,
  sampleFluidSpectrumColor,
} from '../utils/visualizerPalette';
import { WebGLSpectrumCanvas } from './WebGLSpectrumCanvas';

interface BroadcastHeaderAnalyzerProps {
  station: StationState;
  isAudioActive: boolean;
  isStreamActive: boolean;
  externalAnalyser: AnalyserNode | null;
  onStartAudio: () => void;
  currentBar: number;
  currentStep: number;
  swarmArchitecture?: SwarmArchitectureSummary;
  convergenceMode: string;
  visualizerMode: VisualizerMode;
  onChangeVisualizerMode: (mode: VisualizerMode) => void;
}

const MODE_OPTIONS: { id: VisualizerMode; label: string }[] = [
  { id: 'fft', label: 'FFT Spectrum' },
  { id: 'circular_oscilloscope', label: 'Circular Scope' },
  { id: 'matrix_waterfall', label: 'Matrix Waterfall' },
  { id: 'webgl_3d_spectrum', label: '3D Shader' },
];

const FREQ_GUIDES = [
  { hz: 60, label: '60Hz' },
  { hz: 250, label: '250Hz' },
  { hz: 1000, label: '1kHz' },
  { hz: 4000, label: '4kHz' },
  { hz: 12000, label: '12kHz' },
];

function hzToLogNorm(hz: number, minHz = 24, maxHz = 16000): number {
  const clamped = Math.max(minHz, Math.min(maxHz, hz));
  return (Math.log10(clamped) - Math.log10(minHz)) / (Math.log10(maxHz) - Math.log10(minHz));
}

function bandNameForHz(hz: number): string {
  if (hz < 95) return 'Sub-Bass';
  if (hz < 280) return 'Low-End';
  if (hz < 1200) return 'Midrange';
  if (hz < 4500) return 'Presence';
  return 'Upper Air';
}

export function BroadcastHeaderAnalyzer({
  station,
  isAudioActive,
  isStreamActive,
  externalAnalyser,
  onStartAudio,
  currentBar,
  currentStep,
  swarmArchitecture,
  convergenceMode,
  visualizerMode,
  onChangeVisualizerMode,
}: BroadcastHeaderAnalyzerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const waterfallBufferRef = useRef<HTMLCanvasElement | null>(null);
  const drawStaticFrameRef = useRef<(() => void) | null>(null);

  const peakDbRef = useRef<HTMLSpanElement | null>(null);
  const centroidRef = useRef<HTMLSpanElement | null>(null);
  const dominantBandRef = useRef<HTMLSpanElement | null>(null);
  const sampleInfoRef = useRef<HTMLSpanElement | null>(null);

  const anyAudioPlaying = isAudioActive || isStreamActive;

  const propsRef = useRef({
    stationId: station.id,
    filterCutoff: station.currentPatch.filterCutoff,
    bpm: station.currentPatch.bpm,
    anyAudioPlaying,
    isStreamActive,
    externalAnalyser,
    visualizerMode,
  });

  useEffect(() => {
    propsRef.current = {
      stationId: station.id,
      filterCutoff: station.currentPatch.filterCutoff,
      bpm: station.currentPatch.bpm,
      anyAudioPlaying,
      isStreamActive,
      externalAnalyser,
      visualizerMode,
    };
    drawStaticFrameRef.current?.();
  }, [
    station.id,
    station.currentPatch.filterCutoff,
    station.currentPatch.bpm,
    anyAudioPlaying,
    isStreamActive,
    externalAnalyser,
    visualizerMode,
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    const fftBands = 96;
    const circularSpokes = 72;
    const matrixCols = 64;

    const smoothLevels = new Float32Array(fftBands);
    const peakHold = new Float32Array(fftBands);
    const peakHoldTimers = new Float32Array(fftBands);
    const peakHoldVel = new Float32Array(fftBands);
    const peakFlash = new Float32Array(fftBands);

    const circularPeaks = new Float32Array(circularSpokes);
    const circularPeakTimers = new Float32Array(circularSpokes);
    const circularPeakVel = new Float32Array(circularSpokes);
    const circularPeakFlash = new Float32Array(circularSpokes);

    const matrixPeaks = new Float32Array(matrixCols);
    const matrixTimers = new Float32Array(matrixCols);
    const matrixVel = new Float32Array(matrixCols);
    const matrixFlash = new Float32Array(matrixCols);

    let freqData = new Uint8Array(1024);
    let timeData = new Float32Array(2048);
    let rafId = 0;
    let lastMetricPaint = 0;
    let frameTick = 0;
    let lastTime = performance.now();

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
    const tempCell: RgbTuple = [0, 0, 0];

    if (!waterfallBufferRef.current) {
      waterfallBufferRef.current = document.createElement('canvas');
    }
    const wfCanvas = waterfallBufferRef.current;
    const wfCtx = wfCanvas.getContext('2d');

    const renderFrame = () => {
      const nowPerf = performance.now();
      const dt = Math.min(0.08, Math.max(0.001, (nowPerf - lastTime) / 1000));
      lastTime = nowPerf;
      frameTick += 1;

      const props = propsRef.current;
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(320, Math.floor(rect.width * dpr));
      const targetH = Math.max(112, Math.floor(rect.height * dpr));

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      if (wfCanvas.width !== targetW || wfCanvas.height !== targetH) {
        wfCanvas.width = targetW;
        wfCanvas.height = targetH;
        if (wfCtx) {
          wfCtx.fillStyle = '#090B0E';
          wfCtx.fillRect(0, 0, targetW, targetH);
        }
      }

      const w = canvas.width;
      const h = canvas.height;
      const analyser =
        props.isStreamActive && props.externalAnalyser
          ? props.externalAnalyser
          : synthEngine.getAnalyser();

      let sampleRate = 48000;
      let fftSize = 2048;
      let hasLiveAnalyser = false;

      if (props.anyAudioPlaying && analyser) {
        hasLiveAnalyser = true;
        sampleRate = analyser.context.sampleRate || 48000;
        fftSize = analyser.fftSize || 2048;
        if (freqData.length !== analyser.frequencyBinCount) {
          freqData = new Uint8Array(analyser.frequencyBinCount);
        }
        if (timeData.length !== analyser.fftSize) {
          timeData = new Float32Array(analyser.fftSize);
        }
        analyser.getByteFrequencyData(freqData);
        analyser.getFloatTimeDomainData(timeData);
      }

      // Smooth palette color morph across station & active/standby transitions
      const targetPalette = getTargetVisualizerPalette(
        props.stationId,
        props.isStreamActive,
        hasLiveAnalyser
      );
      const colorBlend = prefersReducedMotion ? 1 : 1 - Math.exp(-5.0 * dt);
      lerpVisualizerPalette(activePalette, targetPalette, colorBlend);

      // Compute acoustic telemetry
      let peakLinear = 0;
      let rmsAccum = 0;
      let weightedFreqSum = 0;
      let magSum = 0;
      let maxBinMag = 0;
      let maxBinIdx = 1;

      if (hasLiveAnalyser) {
        for (let i = 0; i < timeData.length; i++) {
          const s = timeData[i];
          const abs = Math.abs(s);
          if (abs > peakLinear) peakLinear = abs;
          rmsAccum += s * s;
        }
        const binHz = sampleRate / fftSize;
        for (let i = 1; i < freqData.length; i++) {
          const mag = freqData[i] / 255;
          const hz = i * binHz;
          if (hz <= 16500) {
            weightedFreqSum += hz * mag;
            magSum += mag;
            if (mag > maxBinMag) {
              maxBinMag = mag;
              maxBinIdx = i;
            }
          }
        }
      } else {
        // Phase-locked standby harmonic reference based on station cutoff/BPM
        const t = prefersReducedMotion ? 0 : nowPerf * 0.0014;
        const binHz = sampleRate / fftSize;
        for (let i = 0; i < timeData.length; i++) {
          const p = (i / timeData.length) * Math.PI * 6 + t * 2.4;
          timeData[i] =
            (Math.sin(p) * 0.1 + Math.sin(p * 2.0 + 0.7) * 0.05) *
            (0.82 + 0.18 * Math.sin(t * 1.3));
        }
        const cutoffNorm = Math.min(1, Math.max(0.15, props.filterCutoff / 5000));
        for (let i = 1; i < freqData.length; i++) {
          const hz = i * binHz;
          const rolloff = Math.exp(-hz / (450 + cutoffNorm * 1800));
          const wave = 0.5 + 0.5 * Math.sin(i * 0.28 - t * 2.6);
          freqData[i] = Math.round(Math.min(255, rolloff * 44 + wave * rolloff * 20));
        }
      }

      // Throttle DOM metric updates to ~12 Hz for clean legibility & low overhead
      if (nowPerf - lastMetricPaint > 80) {
        lastMetricPaint = nowPerf;
        if (hasLiveAnalyser) {
          const db =
            peakLinear > 0.0001
              ? Math.max(-60, Math.min(0, 20 * Math.log10(peakLinear)))
              : -60;
          const centroidHz =
            magSum > 0.01 ? Math.round(weightedFreqSum / magSum) : 0;
          const dominantHz = Math.round(maxBinIdx * (sampleRate / fftSize));

          if (peakDbRef.current) {
            peakDbRef.current.textContent =
              db <= -59.5 ? '-60.0 dBFS' : `${db.toFixed(1)} dBFS`;
          }
          if (centroidRef.current) {
            centroidRef.current.textContent =
              centroidHz > 0 ? `${centroidHz.toLocaleString()} Hz` : '— Hz';
          }
          if (dominantBandRef.current) {
            dominantBandRef.current.textContent =
              maxBinMag > 0.02 ? `${bandNameForHz(dominantHz)} (${dominantHz}Hz)` : 'Silent';
          }
          if (sampleInfoRef.current) {
            sampleInfoRef.current.textContent = `${Math.round(sampleRate / 1000)}kHz · ${fftSize}-pt FFT`;
          }
        } else {
          if (peakDbRef.current) peakDbRef.current.textContent = 'Standby';
          if (centroidRef.current) {
            centroidRef.current.textContent = `Cutoff ${props.filterCutoff} Hz`;
          }
          if (dominantBandRef.current) dominantBandRef.current.textContent = 'Standby';
          if (sampleInfoRef.current) {
            sampleInfoRef.current.textContent = `${props.bpm} BPM · ${fftSize}-pt ready`;
          }
        }
      }

      if (props.visualizerMode === 'webgl_3d_spectrum') {
        if (!prefersReducedMotion) {
          rafId = requestAnimationFrame(renderFrame);
        }
        return;
      }

      ctx.fillStyle = '#090B0E';
      ctx.fillRect(0, 0, w, h);

      if (props.visualizerMode === 'fft') {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
        ctx.lineWidth = Math.max(1, dpr * 0.75);
        for (const frac of [0.25, 0.5, 0.75]) {
          const y = Math.round(h * frac) + 0.5;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
          ctx.stroke();
        }

        ctx.fillStyle = 'rgba(139, 148, 158, 0.52)';
        ctx.font = `${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        for (const guide of FREQ_GUIDES) {
          const x = Math.round(hzToLogNorm(guide.hz) * w);
          ctx.beginPath();
          ctx.moveTo(x + 0.5, 0);
          ctx.lineTo(x + 0.5, h);
          ctx.stroke();
          ctx.fillText(guide.label, Math.min(w - 34 * dpr, x + 4 * dpr), 12 * dpr);
        }

        const nyquist = sampleRate / 2;
        const binCount = freqData.length;
        const bandStepW = w / fftBands;
        const barW = Math.max(2, bandStepW - 1.5 * dpr);
        const maxBarH = h * 0.84;
        const phaseShift = prefersReducedMotion ? 0 : nowPerf * 0.0009;
        const peakX: number[] = [];
        const peakYCoords: number[] = [];

        for (let b = 0; b < fftBands; b++) {
          const normA = b / fftBands;
          const normB = (b + 1) / fftBands;
          const hzA = 24 * Math.pow(16000 / 24, normA);
          const hzB = 24 * Math.pow(16000 / 24, normB);
          const idxA = Math.max(1, Math.floor((hzA / nyquist) * binCount));
          const idxB = Math.min(binCount - 1, Math.max(idxA, Math.ceil((hzB / nyquist) * binCount)));

          let peakBin = 0;
          for (let i = idxA; i <= idxB; i++) {
            if (freqData[i] > peakBin) peakBin = freqData[i];
          }
          const rawLevel = peakBin / 255;

          const smoothRate = rawLevel > smoothLevels[b] ? 0.54 : 0.22;
          smoothLevels[b] = prefersReducedMotion
            ? rawLevel
            : smoothLevels[b] + (rawLevel - smoothLevels[b]) * smoothRate;
          const level = smoothLevels[b];

          if (level >= peakHold[b]) {
            peakHold[b] = level;
            peakHoldTimers[b] = 22;
            peakHoldVel[b] = 0;
            peakFlash[b] = Math.min(1, peakFlash[b] + (hasLiveAnalyser ? 0.65 : 0.2));
          } else if (peakHoldTimers[b] > 0) {
            peakHoldTimers[b] -= dt * 60;
            peakFlash[b] = Math.max(0.16, peakFlash[b] * 0.94);
          } else {
            peakHoldVel[b] += 0.0007 * (dt * 60);
            peakHold[b] = Math.max(level, peakHold[b] - peakHoldVel[b] * (dt * 60));
            peakFlash[b] = Math.max(0, peakFlash[b] * 0.9);
          }

          const barH = Math.max(2 * dpr, level * maxBarH);
          const x = b * bandStepW;
          const y = h - barH;

          // Fluid frequency-swept gradient per band
          const shimmer = 0.5 + 0.5 * Math.sin(normA * Math.PI * 1.5 - phaseShift);
          const colorPos = Math.min(1, normA * 0.72 + shimmer * 0.28);
          rgbMix(activePalette.base, activePalette.mid, colorPos * 0.65, tempBase);
          rgbMix(activePalette.mid, activePalette.crest, colorPos * 0.78 + level * 0.22, tempMid);
          rgbMix(activePalette.crest, activePalette.peakCore, Math.min(1, level * 0.65 + colorPos * 0.35), tempCrest);

          const grad = ctx.createLinearGradient(0, h, 0, h - maxBarH);
          if (hasLiveAnalyser) {
            grad.addColorStop(0, rgbaStr(tempBase, 0.45 + level * 0.42));
            grad.addColorStop(0.55, rgbaStr(tempMid, 0.72 + level * 0.24));
            grad.addColorStop(1, rgbaStr(tempCrest, 0.96));
          } else {
            grad.addColorStop(0, rgbaStr(tempBase, 0.28));
            grad.addColorStop(0.65, rgbaStr(tempMid, 0.18));
            grad.addColorStop(1, rgbaStr(tempCrest, 0.14));
          }
          ctx.fillStyle = grad;
          ctx.fillRect(x, y, barW, barH);

          // Glowing peak trailing wake curtain
          const capY = Math.max(2 * dpr, h - peakHold[b] * maxBarH - 2 * dpr);
          if (peakHold[b] > 0.03) {
            peakX.push(x + barW * 0.5);
            peakYCoords.push(capY);
            if (y - capY > 2.5 * dpr) {
              const wakeGrad = ctx.createLinearGradient(0, capY, 0, y);
              wakeGrad.addColorStop(
                0,
                rgbaStr(
                  activePalette.peakGlow,
                  hasLiveAnalyser ? 0.28 + peakFlash[b] * 0.24 : 0.12
                )
              );
              wakeGrad.addColorStop(1, rgbaStr(activePalette.base, 0));
              ctx.fillStyle = wakeGrad;
              ctx.fillRect(x + barW * 0.15, capY + 1.5 * dpr, barW * 0.7, y - capY - 1.5 * dpr);
            }
          }
        }

        // Smooth glowing peak envelope trace
        if (peakX.length > 2) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(peakX[0], peakYCoords[0]);
          for (let k = 1; k < peakX.length; k++) {
            const xc = (peakX[k - 1] + peakX[k]) * 0.5;
            const yc = (peakYCoords[k - 1] + peakYCoords[k]) * 0.5;
            ctx.quadraticCurveTo(peakX[k - 1], peakYCoords[k - 1], xc, yc);
          }
          ctx.lineTo(peakX[peakX.length - 1], peakYCoords[peakYCoords.length - 1]);
          ctx.strokeStyle = rgbaStr(activePalette.peakGlow, hasLiveAnalyser ? 0.34 : 0.14);
          ctx.lineWidth = Math.max(1, 1.15 * dpr);
          ctx.shadowColor = rgbaStr(activePalette.peakGlow, hasLiveAnalyser ? 0.65 : 0.2);
          ctx.shadowBlur = 5 * dpr;
          ctx.stroke();
          ctx.restore();
        }

        // Dedicated glowing peak-hold cap pass
        ctx.save();
        for (let b = 0; b < fftBands; b++) {
          if (peakHold[b] <= 0.03) continue;
          const x = b * bandStepW;
          const capY = Math.max(2 * dpr, h - peakHold[b] * maxBarH - 2 * dpr);
          const glowAlpha = hasLiveAnalyser
            ? Math.min(1, 0.48 + peakHold[b] * 0.32 + peakFlash[b] * 0.24)
            : 0.28;
          ctx.shadowColor = rgbaStr(activePalette.peakGlow, glowAlpha);
          ctx.shadowBlur = (hasLiveAnalyser ? 6 + peakFlash[b] * 8 : 3) * dpr;
          ctx.fillStyle = rgbaStr(
            activePalette.peakCore,
            hasLiveAnalyser ? 0.8 + peakFlash[b] * 0.2 : 0.38
          );
          ctx.fillRect(x, capY, barW, Math.max(1.8, dpr * 1.8));
        }
        ctx.restore();

        // Overlay luminous time-domain waveform with fluid gradient under-fill
        const midY = h * 0.42;
        const ampScale = h * 0.27;
        const sliceCount = 280;
        const stride = Math.max(1, Math.floor(timeData.length / sliceCount));

        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < sliceCount; i++) {
          const sample = timeData[i * stride] ?? 0;
          const x = (i / (sliceCount - 1)) * w;
          const y = midY - sample * ampScale;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        const waveFillGrad = ctx.createLinearGradient(0, midY - ampScale, 0, h);
        waveFillGrad.addColorStop(0, rgbaStr(activePalette.waveFill, hasLiveAnalyser ? 0.14 : 0.04));
        waveFillGrad.addColorStop(1, rgbaStr(activePalette.waveFill, 0));
        ctx.fillStyle = waveFillGrad;
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < sliceCount; i++) {
          const sample = timeData[i * stride] ?? 0;
          const x = (i / (sliceCount - 1)) * w;
          const y = midY - sample * ampScale;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        const waveStrokeGrad = ctx.createLinearGradient(0, 0, w, 0);
        waveStrokeGrad.addColorStop(0, rgbaStr(activePalette.mid, hasLiveAnalyser ? 0.85 : 0.32));
        waveStrokeGrad.addColorStop(0.5, rgbaStr(activePalette.wave, hasLiveAnalyser ? 0.96 : 0.42));
        waveStrokeGrad.addColorStop(1, rgbaStr(activePalette.crest, hasLiveAnalyser ? 0.88 : 0.34));
        ctx.strokeStyle = waveStrokeGrad;
        ctx.lineWidth = Math.max(1.4, 1.6 * dpr);
        ctx.shadowColor = rgbaStr(activePalette.peakGlow, hasLiveAnalyser ? 0.55 : 0.18);
        ctx.shadowBlur = 6 * dpr;
        ctx.stroke();
        ctx.restore();
      } else if (props.visualizerMode === 'circular_oscilloscope') {
        // Polar Circular Oscilloscope + Fluid Radial Gradient Spokes + Glowing Peak Ring
        const cx = w * 0.5;
        const cy = h * 0.5;
        const maxR = Math.min(w, h) * 0.43;
        const baseR = maxR * 0.68;
        const rms = Math.sqrt(rmsAccum / Math.max(1, timeData.length));

        // Concentric dB reference rings & crosshairs
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.lineWidth = Math.max(1, dpr * 0.75);
        for (const mult of [0.42, 0.68, 0.94]) {
          ctx.beginPath();
          ctx.arc(cx, cy, maxR * mult, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(cx - maxR, cy);
        ctx.lineTo(cx + maxR, cy);
        ctx.moveTo(cx, cy - maxR);
        ctx.lineTo(cx, cy + maxR);
        ctx.stroke();

        // Trigger-stabilize starting index
        let triggerIdx = 0;
        const searchEnd = Math.floor(timeData.length * 0.4);
        for (let i = 1; i < searchEnd; i++) {
          if (timeData[i - 1] < 0 && timeData[i] >= 0) {
            triggerIdx = i;
            break;
          }
        }

        // Inner FFT radial spokes with fluid gradient & orbiting glowing peak holds
        const r0 = maxR * 0.32;
        const spokeSpan = maxR * 0.32;

        for (let s = 0; s < circularSpokes; s++) {
          const angle = (s / circularSpokes) * Math.PI * 2 - Math.PI / 2;
          const binIdx = Math.min(
            freqData.length - 1,
            Math.max(1, Math.floor(Math.pow(s / circularSpokes, 1.4) * (freqData.length * 0.35)))
          );
          const mag = (freqData[binIdx] ?? 0) / 255;

          if (mag >= circularPeaks[s]) {
            circularPeaks[s] = mag;
            circularPeakTimers[s] = 20;
            circularPeakVel[s] = 0;
            circularPeakFlash[s] = Math.min(1, circularPeakFlash[s] + 0.65);
          } else if (circularPeakTimers[s] > 0) {
            circularPeakTimers[s] -= dt * 60;
            circularPeakFlash[s] = Math.max(0.15, circularPeakFlash[s] * 0.94);
          } else {
            circularPeakVel[s] += 0.0008 * (dt * 60);
            circularPeaks[s] = Math.max(mag, circularPeaks[s] - circularPeakVel[s] * (dt * 60));
            circularPeakFlash[s] = Math.max(0, circularPeakFlash[s] * 0.9);
          }

          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          const r1 = r0 + mag * spokeSpan;
          const x0 = cx + cosA * r0;
          const y0 = cy + sinA * r0;
          const x1 = cx + cosA * r1;
          const y1 = cy + sinA * r1;

          const spokeGrad = ctx.createLinearGradient(x0, y0, x1, y1);
          rgbMix(activePalette.base, activePalette.mid, s / circularSpokes, tempBase);
          spokeGrad.addColorStop(0, rgbaStr(tempBase, hasLiveAnalyser ? 0.35 : 0.14));
          spokeGrad.addColorStop(1, rgbaStr(activePalette.crest, hasLiveAnalyser ? 0.35 + mag * 0.62 : 0.24));

          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.strokeStyle = spokeGrad;
          ctx.lineWidth = Math.max(1.3, 1.5 * dpr);
          ctx.stroke();
        }

        // Orbiting glowing circular peak-hold envelope + luminous nodes
        ctx.save();
        ctx.beginPath();
        for (let s = 0; s <= circularSpokes; s++) {
          const idx = s % circularSpokes;
          const angle = (idx / circularSpokes) * Math.PI * 2 - Math.PI / 2;
          const rPeak = r0 + circularPeaks[idx] * spokeSpan + 2.5 * dpr;
          const px = cx + Math.cos(angle) * rPeak;
          const py = cy + Math.sin(angle) * rPeak;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.strokeStyle = rgbaStr(activePalette.peakGlow, hasLiveAnalyser ? 0.32 : 0.12);
        ctx.lineWidth = 1.05 * dpr;
        ctx.shadowColor = rgbaStr(activePalette.peakGlow, hasLiveAnalyser ? 0.6 : 0.2);
        ctx.shadowBlur = 5 * dpr;
        ctx.stroke();

        for (let s = 0; s < circularSpokes; s++) {
          if (circularPeaks[s] <= 0.04) continue;
          const angle = (s / circularSpokes) * Math.PI * 2 - Math.PI / 2;
          const rPeak = r0 + circularPeaks[s] * spokeSpan + 2.5 * dpr;
          const px = cx + Math.cos(angle) * rPeak;
          const py = cy + Math.sin(angle) * rPeak;
          ctx.shadowColor = rgbaStr(activePalette.peakGlow, hasLiveAnalyser ? 0.9 : 0.3);
          ctx.shadowBlur = (4 + circularPeakFlash[s] * 7) * dpr;
          ctx.fillStyle = rgbaStr(
            activePalette.peakCore,
            hasLiveAnalyser ? 0.72 + circularPeakFlash[s] * 0.28 : 0.32
          );
          ctx.beginPath();
          ctx.arc(px, py, Math.max(1.3, (1.4 + circularPeakFlash[s] * 0.8) * dpr), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        // Outer closed circular waveform trace with fluid radial gradient
        const points = 240;
        const windowLen = Math.min(768, timeData.length - triggerIdx);
        ctx.save();
        ctx.beginPath();
        for (let p = 0; p <= points; p++) {
          const t = (p % points) / points;
          const angle = t * Math.PI * 2 - Math.PI / 2;
          const sample = timeData[triggerIdx + Math.floor(t * (windowLen - 1))] ?? 0;
          const r = baseR + sample * (maxR * 0.36);
          const px = cx + Math.cos(angle) * r;
          const py = cy + Math.sin(angle) * r;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();

        const radialFill = ctx.createRadialGradient(cx, cy, maxR * 0.2, cx, cy, maxR * 1.05);
        radialFill.addColorStop(0, rgbaStr(activePalette.base, 0.02));
        radialFill.addColorStop(0.65, rgbaStr(activePalette.mid, hasLiveAnalyser ? 0.1 : 0.04));
        radialFill.addColorStop(1, rgbaStr(activePalette.crest, hasLiveAnalyser ? 0.16 : 0.05));
        ctx.fillStyle = radialFill;
        ctx.fill();

        const ringStroke = ctx.createLinearGradient(cx - maxR, cy - maxR, cx + maxR, cy + maxR);
        ringStroke.addColorStop(0, rgbaStr(activePalette.mid, hasLiveAnalyser ? 0.92 : 0.45));
        ringStroke.addColorStop(0.5, rgbaStr(activePalette.wave, hasLiveAnalyser ? 0.98 : 0.5));
        ringStroke.addColorStop(1, rgbaStr(activePalette.crest, hasLiveAnalyser ? 0.92 : 0.45));
        ctx.strokeStyle = ringStroke;
        ctx.lineWidth = Math.max(1.8, 2.0 * dpr);
        ctx.shadowColor = rgbaStr(activePalette.peakGlow, hasLiveAnalyser ? 0.65 : 0.22);
        ctx.shadowBlur = 7 * dpr;
        ctx.stroke();
        ctx.restore();

        // Side labels
        ctx.fillStyle = 'rgba(139, 148, 158, 0.72)';
        ctx.font = `${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillText(
          hasLiveAnalyser ? `POLAR SCOPE · RMS ${(rms * 100).toFixed(1)}%` : 'POLAR SCOPE · STANDBY',
          10 * dpr,
          14 * dpr
        );
        ctx.fillText('0 dBFS RING', Math.max(10 * dpr, cx + maxR + 12 * dpr), 14 * dpr);
      } else if (wfCtx) {
        // Matrix Waterfall Spectrogram: continuous fluid multi-stop gradient + glowing live peak horizon
        const cellH = Math.max(4, Math.round(4 * dpr));
        const colW = w / matrixCols;
        const cellW = Math.max(2, colW - Math.max(1.5, dpr * 1.4));
        const stripGap = Math.max(8, Math.round(8 * dpr));

        const nyquist = sampleRate / 2;
        const binCount = freqData.length;

        // Scroll buffer and render fluid-gradient spectrum row
        if (frameTick % 2 === 0 || hasLiveAnalyser) {
          wfCtx.drawImage(wfCanvas, 0, cellH, w, h - cellH, 0, 0, w, h - cellH);
          const rowY = h - cellH - stripGap;
          wfCtx.fillStyle = '#090B0E';
          wfCtx.fillRect(0, rowY, w, cellH + stripGap);

          for (let c = 0; c < matrixCols; c++) {
            const hzA = 24 * Math.pow(16000 / 24, c / matrixCols);
            const hzB = 24 * Math.pow(16000 / 24, (c + 1) / matrixCols);
            const idxA = Math.max(1, Math.floor((hzA / nyquist) * binCount));
            const idxB = Math.min(binCount - 1, Math.max(idxA, Math.ceil((hzB / nyquist) * binCount)));
            let maxVal = 0;
            for (let i = idxA; i <= idxB; i++) {
              if (freqData[i] > maxVal) maxVal = freqData[i];
            }
            const v = maxVal / 255;

            if (v >= matrixPeaks[c]) {
              matrixPeaks[c] = v;
              matrixTimers[c] = 18;
              matrixVel[c] = 0;
              matrixFlash[c] = Math.min(1, matrixFlash[c] + (hasLiveAnalyser ? 0.65 : 0.15));
            } else if (matrixTimers[c] > 0) {
              matrixTimers[c] -= dt * 60;
              matrixFlash[c] = Math.max(0.14, matrixFlash[c] * 0.94);
            } else {
              matrixVel[c] += 0.0009 * (dt * 60);
              matrixPeaks[c] = Math.max(v, matrixPeaks[c] - matrixVel[c] * (dt * 60));
              matrixFlash[c] = Math.max(0, matrixFlash[c] * 0.9);
            }

            sampleFluidSpectrumColor(activePalette, v, tempCell);
            const alpha = v < 0.03 ? 0.18 : Math.min(0.98, 0.32 + v * 0.72);
            wfCtx.fillStyle = rgbaStr(tempCell, alpha);
            wfCtx.fillRect(
              c * colW + 0.5 * dpr,
              rowY + 0.5 * dpr,
              cellW,
              Math.max(2, cellH - 1 * dpr)
            );
          }
        }

        ctx.drawImage(wfCanvas, 0, 0);

        // Glowing Peak-Hold Horizon Strip along bottom edge of waterfall
        const peakRowY = h - stripGap + 1 * dpr;
        const peakRowH = Math.max(3, stripGap - 3 * dpr);
        ctx.fillStyle = 'rgba(9, 11, 14, 0.9)';
        ctx.fillRect(0, h - stripGap, w, stripGap);

        ctx.save();
        for (let c = 0; c < matrixCols; c++) {
          const pv = matrixPeaks[c];
          sampleFluidSpectrumColor(activePalette, pv, tempCell);
          const x = c * colW + 0.5 * dpr;
          if (pv > 0.06) {
            ctx.shadowColor = rgbaStr(activePalette.peakGlow, Math.min(1, 0.4 + pv * 0.5 + matrixFlash[c] * 0.25));
            ctx.shadowBlur = (hasLiveAnalyser ? 4 + matrixFlash[c] * 7 : 2) * dpr;
            ctx.fillStyle = rgbaStr(tempCell, Math.min(1, 0.45 + pv * 0.55));
          } else {
            ctx.shadowBlur = 0;
            ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
          }
          ctx.fillRect(x, peakRowY, cellW, peakRowH);
        }
        ctx.restore();

        // Matrix frequency guide header strip
        ctx.fillStyle = 'rgba(9, 11, 14, 0.7)';
        ctx.fillRect(0, 0, w, 17 * dpr);
        ctx.fillStyle = 'rgba(241, 243, 245, 0.72)';
        ctx.font = `${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        for (const guide of FREQ_GUIDES) {
          const x = Math.round(hzToLogNorm(guide.hz) * w);
          ctx.fillText(guide.label, Math.min(w - 34 * dpr, x + 4 * dpr), 12 * dpr);
        }
      }

      if (!prefersReducedMotion) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    drawStaticFrameRef.current = prefersReducedMotion ? renderFrame : null;
    rafId = requestAnimationFrame(renderFrame);
    return () => {
      drawStaticFrameRef.current = null;
      cancelAnimationFrame(rafId);
    };
  }, []);

  const consensusPct = swarmArchitecture
    ? Math.round(swarmArchitecture.averageConsensusScore * 100)
    : 84;
  const totalModels = swarmArchitecture?.totalModels ?? 512;

  return (
    <section
      aria-label="Live broadcast header spectrum analyzer"
      className="rounded-lg border border-white/10 bg-[#0F1318]/92 p-4 sm:p-5 backdrop-blur-[2px]"
    >
      {/* Top Broadcast Header Strip */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#8B949E]">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-400">
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Live Broadcast Analyzer</span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[#D1D5DB] tabular-nums">
              {station.name} ({station.frequency})
            </span>
            <span aria-hidden="true">·</span>
            <span className="truncate text-[#9CA3AF]">
              {totalModels} Hybrid Swarm · {convergenceMode} ({consensusPct}% Quorum)
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="font-display text-base font-semibold text-[#F1F3F5] sm:text-lg truncate">
              {station.currentPatch.title}
            </h2>
            <span className="font-mono text-xs text-[#8B949E] tabular-nums">
              {station.currentPatch.bpm} BPM · {station.genreLabel}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="tablist"
            aria-label="Spectrum analyzer inspection mode"
            className="inline-flex rounded-md border border-white/10 bg-[#090B0E] p-0.5"
          >
            {MODE_OPTIONS.map((opt) => {
              const selected = visualizerMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onChangeVisualizerMode(opt.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    selected
                      ? 'bg-[#1C222B] text-amber-300'
                      : 'text-[#8B949E] hover:text-[#F1F3F5]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {!anyAudioPlaying && (
            <button
              type="button"
              onClick={onStartAudio}
              className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0A0C0F] hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Start Audio</span>
            </button>
          )}
        </div>
      </div>

      {/* Real-Time FFT Spectrum / Circular Oscilloscope / Matrix Waterfall / 3D WebGL Shader */}
      <div className="mt-3 overflow-hidden rounded-md border border-white/8 bg-[#090B0E]">
        {visualizerMode === 'webgl_3d_spectrum' && (
          <WebGLSpectrumCanvas
            stationId={station.id}
            bpm={station.currentPatch.bpm}
            filterCutoff={station.currentPatch.filterCutoff}
            isAudioActive={isAudioActive}
            isStreamActive={isStreamActive}
            externalAnalyser={externalAnalyser}
          />
        )}
        <canvas
          ref={canvasRef}
          className={
            visualizerMode === 'webgl_3d_spectrum'
              ? 'hidden'
              : 'block h-32 w-full sm:h-36'
          }
          aria-label="Real-time Web Audio visualizer canvas"
        />
      </div>

      {/* Live Acoustic Inspection Readouts */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 font-mono text-[11px] text-[#8B949E] tabular-nums">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            Peak:{' '}
            <strong ref={peakDbRef} className="font-medium text-[#F1F3F5]">
              {anyAudioPlaying ? '0.0 dBFS' : 'Standby'}
            </strong>
          </span>
          <span>
            Centroid:{' '}
            <strong ref={centroidRef} className="font-medium text-amber-300">
              Cutoff {station.currentPatch.filterCutoff} Hz
            </strong>
          </span>
          <span>
            Dominant:{' '}
            <strong ref={dominantBandRef} className="font-medium text-[#D1D5DB]">
              {anyAudioPlaying ? 'Analyzing' : 'Standby'}
            </strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span ref={sampleInfoRef} className="text-[#6E7781]">
            {station.currentPatch.bpm} BPM · 2048-pt ready
          </span>
          <span className="text-[#D1D5DB]">
            Bar {currentBar + 1}/4 · Step {String(currentStep + 1).padStart(2, '0')}/16
          </span>
        </div>
      </div>
    </section>
  );
}
