import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Lock, RotateCcw, Unlock, Upload } from 'lucide-react';
import { synthEngine } from '../audio/HybridSynthEngine';
import {
  SPATIAL_STEM_KEYS,
  computeStemSpatialCoords,
  resolvePatchSpatial,
} from '../audio/spatialConfig';
import {
  SpatialPanningMode,
  StationGenre,
  StemKey,
  StemMixerState,
  StemSpatialConfig,
  SynthPatch,
} from '../types/radio';

interface SpatialVectorOverridePanelProps {
  stationId: StationGenre;
  patch: SynthPatch;
  stemMixer: StemMixerState;
  isAudioActive: boolean;
  currentBar: number;
  currentStep: number;
  onUpdatePatch: (stationId: StationGenre, partial: Partial<SynthPatch>) => void;
}

interface LiveStemVector {
  x: number;
  y: number;
  z: number;
  metersX: number;
  metersY: number;
  metersZ: number;
  isOverridden: boolean;
}

const STEM_INFO: Record<
  StemKey,
  { label: string; short: string; hex: string; textClass: string }
> = {
  drums: { label: 'Drums', short: 'DRM', hex: '#F59E0B', textClass: 'text-amber-300' },
  bass: { label: 'Sub & Bass', short: 'BAS', hex: '#10B981', textClass: 'text-emerald-300' },
  lead: { label: 'Lead & Arp', short: 'LED', hex: '#22D3EE', textClass: 'text-cyan-300' },
  pad: { label: 'Pad Chords', short: 'PAD', hex: '#A78BFA', textClass: 'text-violet-300' },
};

function isStemAudible(stem: StemKey, mixer: StemMixerState): boolean {
  const anySolo = SPATIAL_STEM_KEYS.some((k) => mixer[k].solo);
  const ch = mixer[stem];
  return !ch.mute && (!anySolo || ch.solo);
}

function project3D(
  x: number,
  y: number,
  z: number,
  yawRad: number,
  pitchRad: number,
  width: number,
  height: number
): { sx: number; sy: number; depth: number; scale: number } {
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const x1 = x * cosY - z * sinY;
  const z1 = x * sinY + z * cosY;

  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  const y2 = y * cosP - z1 * sinP;
  const z2 = y * sinP + z1 * cosP;

  const camDist = 3.6;
  const depth = camDist + z2;
  const fov = Math.min(width, height) * 0.92;
  const scale = fov / Math.max(0.75, depth);

  return {
    sx: width * 0.5 + x1 * scale,
    sy: height * 0.54 - y2 * scale,
    depth,
    scale,
  };
}

export function SpatialVectorOverridePanel({
  stationId,
  patch,
  stemMixer,
  isAudioActive,
  currentBar,
  currentStep,
  onUpdatePatch,
}: SpatialVectorOverridePanelProps) {
  const [overrides, setOverrides] = useState<Partial<Record<StemKey, StemSpatialConfig>>>(
    () => synthEngine.getSpatialOverride() ?? {}
  );
  const [vectors, setVectors] = useState<Record<StemKey, LiveStemVector>>(() =>
    synthEngine.getLivePannerVectors()
  );
  const [panningMode, setPanningMode] = useState<SpatialPanningMode>(() =>
    synthEngine.getPanningModel()
  );
  const [camera, setCamera] = useState<{ yaw: number; pitch: number }>({
    yaw: 0.42,
    pitch: 0.48,
  });
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef<((nowMs: number) => void) | null>(null);
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });

  const resolvedAuto = resolvePatchSpatial(patch, stationId);
  const step64 = isAudioActive ? (currentBar * 16 + currentStep) % 64 : 0;
  const overrideCount = SPATIAL_STEM_KEYS.filter((k) => Boolean(overrides[k])).length;

  // Sync overrides to HybridSynthEngine whenever updated
  useEffect(() => {
    synthEngine.setSpatialOverride(overrideCount > 0 ? overrides : null);
  }, [overrides, overrideCount]);

  // Clear local override map if user resets station externally or wants fresh state? Keep overrides sticky until released.
  // Poll live PannerNode coordinates + render 3D-perspective canvas
  useEffect(() => {
    let rafId = 0;
    let lastUiSync = 0;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const freqBins = new Uint8Array(64);

    const drawFrame = (nowMs: number) => {
      const liveVectors = synthEngine.getLivePannerVectors();

      // Throttle React DOM state updates to ~15fps while canvas draws at smooth 60fps
      if (nowMs - lastUiSync > 65) {
        lastUiSync = nowMs;
        setVectors(liveVectors);
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(240, Math.round(rect.width));
        const h = Math.max(200, Math.round(rect.height));
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.scale(dpr, dpr);
          ctx.clearRect(0, 0, w, h);

          // Sample master energy for subtle node pulse
          let audioEnergy = 0;
          const analyser = synthEngine.getAnalyser();
          if (isAudioActive && analyser && !reducedMotion) {
            analyser.getByteFrequencyData(freqBins);
            let sum = 0;
            for (let i = 0; i < 24; i++) sum += freqBins[i];
            audioEnergy = sum / (24 * 255);
          }

          const { yaw, pitch } = cameraRef.current;
          const floorY = -0.55;

          // Subtle stage backdrop gradient
          const bg = ctx.createRadialGradient(
            w * 0.5,
            h * 0.52,
            10,
            w * 0.5,
            h * 0.52,
            Math.max(w, h) * 0.65
          );
          bg.addColorStop(0, '#131822');
          bg.addColorStop(1, '#090B0E');
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, w, h);

          // 3D perspective floor plane grid (-1.2 .. +1.2 in X and Z)
          ctx.lineWidth = 1;
          const gridSteps = [-1.2, -0.8, -0.4, 0, 0.4, 0.8, 1.2];
          for (const g of gridSteps) {
            const isAxis = Math.abs(g) < 0.01;
            ctx.strokeStyle = isAxis
              ? 'rgba(255,255,255,0.14)'
              : 'rgba(255,255,255,0.05)';

            const a = project3D(g, floorY, -1.2, yaw, pitch, w, h);
            const b = project3D(g, floorY, 1.2, yaw, pitch, w, h);
            ctx.beginPath();
            ctx.moveTo(a.sx, a.sy);
            ctx.lineTo(b.sx, b.sy);
            ctx.stroke();

            const c = project3D(-1.2, floorY, g, yaw, pitch, w, h);
            const d = project3D(1.2, floorY, g, yaw, pitch, w, h);
            ctx.beginPath();
            ctx.moveTo(c.sx, c.sy);
            ctx.lineTo(d.sx, d.sy);
            ctx.stroke();
          }

          // Upper ceiling boundary ring at y = +0.85 for 3D box volume cue
          ctx.strokeStyle = 'rgba(34, 211, 238, 0.09)';
          const corners = [
            project3D(-1.2, 0.85, -1.2, yaw, pitch, w, h),
            project3D(1.2, 0.85, -1.2, yaw, pitch, w, h),
            project3D(1.2, 0.85, 1.2, yaw, pitch, w, h),
            project3D(-1.2, 0.85, 1.2, yaw, pitch, w, h),
          ];
          ctx.beginPath();
          corners.forEach((pt, idx) =>
            idx === 0 ? ctx.moveTo(pt.sx, pt.sy) : ctx.lineTo(pt.sx, pt.sy)
          );
          ctx.closePath();
          ctx.stroke();

          // Front (-Z) & Rear (+Z) markers on floor
          const frontMark = project3D(0, floorY, -1.32, yaw, pitch, w, h);
          const rearMark = project3D(0, floorY, 1.32, yaw, pitch, w, h);
          ctx.fillStyle = 'rgba(156, 163, 175, 0.7)';
          ctx.font = '600 9px monospace';
          ctx.textAlign = 'center';
          ctx.fillText('FRONT (-Z)', frontMark.sx, frontMark.sy + 3);
          ctx.fillText('REAR (+Z)', rearMark.sx, rearMark.sy + 3);

          // Listener origin (0, 0, 0) + forward cone (-Z)
          const listenerPt = project3D(0, 0, 0, yaw, pitch, w, h);
          const listenerFloor = project3D(0, floorY, 0, yaw, pitch, w, h);
          const forwardTip = project3D(0, 0, -0.38, yaw, pitch, w, h);

          ctx.strokeStyle = 'rgba(241, 243, 245, 0.25)';
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(listenerFloor.sx, listenerFloor.sy);
          ctx.lineTo(listenerPt.sx, listenerPt.sy);
          ctx.stroke();
          ctx.setLineDash([]);

          // Forward direction vector
          ctx.strokeStyle = 'rgba(241, 243, 245, 0.65)';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(listenerPt.sx, listenerPt.sy);
          ctx.lineTo(forwardTip.sx, forwardTip.sy);
          ctx.stroke();

          ctx.fillStyle = '#181D26';
          ctx.strokeStyle = 'rgba(241, 243, 245, 0.78)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(listenerPt.sx, listenerPt.sy, 6.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          // Prepare depth-sorted stem nodes so far stems draw behind near stems
          const stemItems = SPATIAL_STEM_KEYS.map((stem) => {
            const v = liveVectors[stem];
            const audible = isStemAudible(stem, stemMixer);
            const cfg = overrides[stem] ?? resolvedAuto[stem];
            const pos3 = project3D(v.x, v.y, v.z, yaw, pitch, w, h);
            const floor3 = project3D(v.x, floorY, v.z, yaw, pitch, w, h);
            return { stem, v, audible, cfg, pos3, floor3 };
          }).sort((a, b) => b.pos3.depth - a.pos3.depth);

          for (const item of stemItems) {
            const meta = STEM_INFO[item.stem];
            const alpha = item.audible ? 1 : 0.28;

            // Draw 3D automated motion path if active
            if (item.cfg.motion !== 'static' && item.cfg.orbitRadius > 0.03) {
              ctx.save();
              ctx.globalAlpha = 0.26 * alpha;
              ctx.strokeStyle = meta.hex;
              ctx.lineWidth = 1;
              ctx.setLineDash([2, 3]);
              ctx.beginPath();
              for (let i = 0; i <= 32; i++) {
                const c = computeStemSpatialCoords(item.cfg, (i / 32) * 64);
                const p = project3D(c.x, c.y, c.z, yaw, pitch, w, h);
                if (i === 0) ctx.moveTo(p.sx, p.sy);
                else ctx.lineTo(p.sx, p.sy);
              }
              ctx.stroke();
              ctx.restore();
            }

            // Elevation drop line + floor shadow ellipse
            ctx.save();
            ctx.globalAlpha = 0.42 * alpha;
            ctx.strokeStyle = meta.hex;
            ctx.lineWidth = 1;
            ctx.setLineDash([2, 2]);
            ctx.beginPath();
            ctx.moveTo(item.pos3.sx, item.pos3.sy);
            ctx.lineTo(item.floor3.sx, item.floor3.sy);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.fillStyle = meta.hex;
            ctx.globalAlpha = 0.22 * alpha;
            ctx.beginPath();
            ctx.ellipse(item.floor3.sx, item.floor3.sy, 7, 3.5, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();

            // Vector ray from listener (0,0,0) to stem (x,y,z)
            ctx.save();
            ctx.globalAlpha = (item.v.isOverridden ? 0.65 : 0.4) * alpha;
            ctx.strokeStyle = meta.hex;
            ctx.lineWidth = item.v.isOverridden ? 1.8 : 1.25;
            ctx.beginPath();
            ctx.moveTo(listenerPt.sx, listenerPt.sy);
            ctx.lineTo(item.pos3.sx, item.pos3.sy);
            ctx.stroke();
            ctx.restore();

            // Perspective-scaled sphere node
            const perspectiveSize = Math.max(7, Math.min(15, (item.pos3.scale / 85) * 9.5));
            const pulse = item.audible ? audioEnergy * 4.5 : 0;

            ctx.save();
            ctx.globalAlpha = 0.18 * alpha;
            ctx.fillStyle = meta.hex;
            ctx.beginPath();
            ctx.arc(item.pos3.sx, item.pos3.sy, perspectiveSize + 4 + pulse, 0, Math.PI * 2);
            ctx.fill();

            ctx.globalAlpha = alpha;
            ctx.fillStyle = '#0B0E14';
            ctx.strokeStyle = meta.hex;
            ctx.lineWidth = item.v.isOverridden ? 2.4 : 1.7;
            ctx.beginPath();
            ctx.arc(item.pos3.sx, item.pos3.sy, perspectiveSize, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = meta.hex;
            ctx.font = '700 8px monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(meta.short, item.pos3.sx, item.pos3.sy + 0.5);
            ctx.restore();
          }

          ctx.restore();
        }
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    drawRef.current = drawFrame;
    rafId = window.requestAnimationFrame(drawFrame);
    return () => {
      drawRef.current = null;
      window.cancelAnimationFrame(rafId);
    };
  }, [isAudioActive, overrides, resolvedAuto, stemMixer]);

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches && drawRef.current) {
      const id = window.requestAnimationFrame((ts) => drawRef.current?.(ts));
      return () => window.cancelAnimationFrame(id);
    }
  }, [camera]);

  const setStemManualAxis = (
    stem: StemKey,
    axis: 'x' | 'y' | 'z',
    val: number
  ) => {
    const live = vectors[stem];
    const currentOverride = overrides[stem];
    const base: StemSpatialConfig = currentOverride ?? {
      x: live.x,
      y: live.y,
      z: live.z,
      motion: 'static',
      speedCyclesPerBar: resolvedAuto[stem].speedCyclesPerBar,
      orbitRadius: 0,
    };
    setOverrides((prev) => ({
      ...prev,
      [stem]: {
        ...base,
        motion: 'static',
        orbitRadius: 0,
        [axis]: Number(val.toFixed(2)),
      },
    }));
  };

  const toggleStemOverride = (stem: StemKey) => {
    setOverrides((prev) => {
      if (prev[stem]) {
        const next = { ...prev };
        delete next[stem];
        return next;
      }
      const live = vectors[stem];
      return {
        ...prev,
        [stem]: {
          x: Number(live.x.toFixed(2)),
          y: Number(live.y.toFixed(2)),
          z: Number(live.z.toFixed(2)),
          motion: 'static',
          speedCyclesPerBar: resolvedAuto[stem].speedCyclesPerBar,
          orbitRadius: 0,
        },
      };
    });
  };

  const releaseAllOverrides = () => {
    setOverrides({});
  };

  const commitOverridesToPatch = () => {
    if (overrideCount === 0) return;
    const merged = {
      ...resolvedAuto,
      ...overrides,
    };
    onUpdatePatch(stationId, { spatial: merged });
    setOverrides({});
  };

  const handleCanvasPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCanvasPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.lastX;
    const dy = e.clientY - dragRef.current.lastY;
    dragRef.current.lastX = e.clientX;
    dragRef.current.lastY = e.clientY;
    setCamera((prev) => ({
      yaw: prev.yaw + dx * 0.008,
      pitch: Math.max(0.08, Math.min(1.25, prev.pitch + dy * 0.006)),
    }));
  };

  const handleCanvasPointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.active) {
      dragRef.current.active = false;
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <section
      aria-label="Live PannerNode 3D Vector Monitor and Manual Override"
      className="rounded-lg border border-white/8 bg-[#111419]/88 p-5 backdrop-blur-[2px] space-y-5"
    >
      <div className="flex flex-col gap-3 border-b border-white/8 pb-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-base font-semibold text-[#F1F3F5]">
            Live PannerNode Vector Matrix & 3D Perspective Stage
          </h2>
          <p className="mt-1 text-xs text-[#8B949E]">
            Real-time Web Audio HRTF (x, y, z) vectors for each musical stem. Lock any stem to manually override the Superintendent&apos;s automated spatial movement.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="3D spatializer calibration mode"
            className="flex items-center gap-1 rounded-md border border-white/10 bg-[#0B0D11] p-1"
          >
            {(
              [
                { id: 'HRTF' as const, label: 'HRTF Phones' },
                { id: 'equalpower' as const, label: 'Studio Monitors' },
              ]
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => {
                  setPanningMode(mode.id);
                  synthEngine.setPanningModel(mode.id);
                }}
                aria-pressed={panningMode === mode.id}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  panningMode === mode.id
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-[#8B949E] hover:text-[#F1F3F5]'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {overrideCount > 0 && (
            <>
              <button
                type="button"
                onClick={commitOverridesToPatch}
                className="inline-flex items-center gap-1.5 rounded-md border border-cyan-500/45 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 transition-colors whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Apply Override to Station</span>
              </button>
              <button
                type="button"
                onClick={releaseAllOverrides}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/14 bg-[#171B22] px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:bg-[#1E242E] transition-colors whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <span>Resume Auto ({overrideCount})</span>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
        {/* Compact 3D-Perspective Soundstage Canvas */}
        <div className="lg:col-span-5 flex flex-col justify-between gap-2">
          <div className="relative h-[290px] w-full overflow-hidden rounded-lg border border-white/10 bg-[#090B0E]">
            <canvas
              ref={canvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              aria-label="3D perspective canvas showing live PannerNode stem depth, width, and elevation"
              className="h-full w-full touch-none cursor-grab active:cursor-grabbing"
            />
            <div className="pointer-events-none absolute left-3 top-2.5 flex items-center gap-2 text-[11px] font-mono text-[#9CA3AF]">
              <span>3D Soundstage</span>
              <span aria-hidden="true">·</span>
              <span>
                {isAudioActive
                  ? `Bar ${currentBar + 1} Step ${String(currentStep + 1).padStart(2, '0')}`
                  : 'Standby'}
              </span>
            </div>
            <div className="pointer-events-none absolute right-3 top-2.5 text-[10px] font-mono text-[#6E7781]">
              Drag to orbit camera
            </div>
            <div className="absolute right-2.5 bottom-2.5 flex items-center gap-1">
              {(
                [
                  { label: 'Iso', yaw: 0.42, pitch: 0.48 },
                  { label: 'Top', yaw: 0, pitch: 1.24 },
                  { label: 'Front', yaw: 0, pitch: 0.14 },
                ]
              ).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setCamera({ yaw: preset.yaw, pitch: preset.pitch })}
                  className="rounded border border-white/12 bg-[#0B0D11]/85 px-2 py-1 text-[10px] font-mono text-[#9CA3AF] hover:text-[#F1F3F5] backdrop-blur-sm"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8B949E]">
            <span>Origin (0, 0, 0) = Listener Head</span>
            <span className="font-mono tabular-nums">
              {overrideCount === 0
                ? 'All stems following Superintendent'
                : `${overrideCount} stem${overrideCount > 1 ? 's' : ''} under manual override`}
            </span>
          </div>
        </div>

        {/* Real-Time Stem (x, y, z) Vectors & Manual Axis Overrides */}
        <div className="lg:col-span-7 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {SPATIAL_STEM_KEYS.map((stem) => {
            const meta = STEM_INFO[stem];
            const v = vectors[stem];
            const audible = isStemAudible(stem, stemMixer);
            const manualCfg = overrides[stem];
            const isManual = Boolean(manualCfg);
            const autoCfg = resolvedAuto[stem];
            const autoInstant = computeStemSpatialCoords(autoCfg, step64);
            const displayX = isManual ? manualCfg!.x : v.x;
            const displayY = isManual ? manualCfg!.y : v.y;
            const displayZ = isManual ? manualCfg!.z : v.z;
            const magnitude = Math.hypot(displayX, displayY, displayZ);
            const azimuthDeg = Math.round(
              (Math.atan2(displayX, -displayZ) * 180) / Math.PI
            );

            return (
              <div
                key={stem}
                className={`rounded-md border p-3.5 space-y-3 transition-colors ${
                  isManual
                    ? 'border-cyan-500/45 bg-[#151A22]'
                    : 'border-white/8 bg-[#0B0D11]'
                } ${!audible ? 'opacity-65' : ''}`}
              >
                <div className="flex items-start justify-between gap-2 border-b border-white/8 pb-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span className={`font-semibold ${meta.textClass}`}>
                        {meta.label}
                      </span>
                      <span className="text-[#6E7781]" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-[11px] text-[#8B949E]">
                        {audible ? 'Active' : 'Muted'}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-[#D1D5DB] tabular-nums">
                      vec({displayX.toFixed(2)}, {displayY.toFixed(2)}, {displayZ.toFixed(2)})
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleStemOverride(stem)}
                    aria-pressed={isManual}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      isManual
                        ? 'border-cyan-500/60 bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30'
                        : 'border-white/12 bg-[#14181F] text-[#9CA3AF] hover:text-[#F1F3F5]'
                    }`}
                  >
                    {isManual ? (
                      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <Unlock className="h-3 w-3 shrink-0" aria-hidden="true" />
                    )}
                    <span>{isManual ? 'Manual' : 'Auto'}</span>
                  </button>
                </div>

                {/* Live Magnitude / Azimuth / Meters Telemetry */}
                <div className="flex items-center justify-between font-mono text-[10px] text-[#8B949E] tabular-nums">
                  <span>
                    |v| {magnitude.toFixed(2)} ({(magnitude * 3.2).toFixed(1)}m)
                  </span>
                  <span>Azimuth {azimuthDeg >= 0 ? `+${azimuthDeg}` : azimuthDeg}°</span>
                </div>

                {/* X / Y / Z Manual Vector Override Sliders */}
                <div className="space-y-2">
                  {(
                    [
                      { axis: 'x' as const, label: 'X Width', val: displayX, min: -1.2, max: 1.2 },
                      { axis: 'y' as const, label: 'Y Elev', val: displayY, min: -1.0, max: 1.0 },
                      { axis: 'z' as const, label: 'Z Depth', val: displayZ, min: -1.2, max: 1.2 },
                    ]
                  ).map((row) => (
                    <div key={row.axis} className="flex items-center gap-2">
                      <span className="w-14 font-mono text-[10px] text-[#8B949E] shrink-0">
                        {row.label}
                      </span>
                      <input
                        type="range"
                        min={row.min}
                        max={row.max}
                        step={0.02}
                        value={row.val}
                        onChange={(e) =>
                          setStemManualAxis(stem, row.axis, Number(e.target.value))
                        }
                        aria-label={`${meta.label} manual ${row.axis.toUpperCase()} coordinate override`}
                        className="synth-slider flex-1"
                      />
                      <span className="w-11 text-right font-mono text-[10px] text-[#F1F3F5] tabular-nums shrink-0">
                        {row.val >= 0 ? `+${row.val.toFixed(2)}` : row.val.toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>

                {isManual && (
                  <div className="text-[10px] font-mono text-[#6E7781] tabular-nums">
                    Superintendent target: ({autoInstant.x.toFixed(2)}, {autoInstant.y.toFixed(2)},{' '}
                    {autoInstant.z.toFixed(2)})
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
