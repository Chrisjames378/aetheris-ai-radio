import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { synthEngine } from '../audio/HybridSynthEngine';
import { RegionalMoodBucket, StationGenre, WorldRegionId } from '../types/radio';

interface MoodReactiveBackgroundCanvasProps {
  regionalMood: Record<WorldRegionId, RegionalMoodBucket> | null;
  activeStationId: StationGenre;
  listenerRegion: WorldRegionId;
  isAudioActive: boolean;
}

type Rgb = [number, number, number];

const REGION_IDS: WorldRegionId[] = [
  'north_america',
  'latin_america',
  'europe',
  'middle_east_africa',
  'asia_pacific',
  'oceania',
];

const STATION_IDLE_TINT: Record<StationGenre, Rgb> = {
  witchhouse: [148, 108, 224],
  wave: [56, 189, 248],
  future_garage: [45, 212, 191],
  progressive_trance: [245, 158, 11],
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(current: Rgb, target: Rgb, t: number): Rgb {
  return [
    lerp(current[0], target[0], t),
    lerp(current[1], target[1], t),
    lerp(current[2], target[2], t),
  ];
}

function sentimentToRgb(sentiment: number | null, fallback: Rgb): Rgb {
  if (sentiment === null) return fallback;
  const clamped = Math.max(-1, Math.min(1, sentiment));
  const negative: Rgb = [239, 68, 68];
  const neutral: Rgb = [245, 158, 11];
  const positive: Rgb = [16, 185, 129];

  if (clamped < 0) {
    return lerpRgb(neutral, negative, Math.abs(clamped));
  }
  return lerpRgb(neutral, positive, clamped);
}

function computePaletteTargets(
  regionalMood: Record<WorldRegionId, RegionalMoodBucket> | null,
  activeStationId: StationGenre,
  listenerRegion: WorldRegionId
): { primary: Rgb; secondary: Rgb } {
  const idleBase = STATION_IDLE_TINT[activeStationId] ?? [56, 189, 248];
  const idleSecondary: Rgb =
    activeStationId === 'witchhouse'
      ? [245, 158, 11]
      : activeStationId === 'wave'
        ? [167, 139, 250]
        : activeStationId === 'future_garage'
          ? [251, 191, 36]
          : [56, 189, 248];

  if (!regionalMood) {
    return { primary: idleBase, secondary: idleSecondary };
  }

  let totalWeight = 0;
  let weightedR = 0;
  let weightedG = 0;
  let weightedB = 0;
  let listenerColor = idleSecondary;

  for (const regionId of REGION_IDS) {
    const bucket = regionalMood[regionId];
    const allUp = bucket?.upvotes ?? 0;
    const allDown = bucket?.downvotes ?? 0;
    const stTallies = bucket?.byStation?.[activeStationId] ?? { up: 0, down: 0 };

    const allTotal = allUp + allDown;
    const stTotal = stTallies.up + stTallies.down;

    const allSentiment = allTotal > 0 ? (allUp - allDown) / allTotal : null;
    const stSentiment = stTotal > 0 ? (stTallies.up - stTallies.down) / stTotal : null;

    const blendedSentiment =
      stSentiment !== null && allSentiment !== null
        ? stSentiment * 0.55 + allSentiment * 0.45
        : allSentiment ?? stSentiment;

    const targetColor = sentimentToRgb(blendedSentiment, idleBase);
    if (regionId === listenerRegion && (allTotal > 0 || stTotal > 0)) {
      listenerColor = targetColor;
    }

    const regionMultiplier = regionId === listenerRegion ? 1.5 : 1.0;
    const voteWeight =
      (allTotal * 1.4 + stTotal * 0.8 + (bucket?.activeListeners ?? 0) * 0.5 + 0.15) *
      regionMultiplier;

    if (allTotal > 0 || stTotal > 0) {
      totalWeight += voteWeight;
      weightedR += targetColor[0] * voteWeight;
      weightedG += targetColor[1] * voteWeight;
      weightedB += targetColor[2] * voteWeight;
    }
  }

  const primary: Rgb =
    totalWeight > 0
      ? [weightedR / totalWeight, weightedG / totalWeight, weightedB / totalWeight]
      : idleBase;

  return { primary, secondary: listenerColor };
}

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl =
      (probe.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (probe.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '')
      : '';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(renderer);
  } catch {
    return true;
  }
}

const VERTEX_SHADER = `
  uniform sampler2D uFftTex;
  uniform float uTime;
  uniform float uBass;
  uniform float uMid;
  varying vec2 vUv;
  varying float vEnergy;

  void main() {
    vUv = uv;
    vec3 pos = position;

    float freqCoord = clamp(abs(uv.x - 0.5) * 2.0, 0.02, 0.98);
    float fftVal = texture2D(uFftTex, vec2(freqCoord, 0.5)).r;

    float harmonic1 = sin(pos.x * 0.48 + uTime * 0.65 + pos.y * 0.35);
    float harmonic2 = cos(pos.x * 0.92 - uTime * 0.45 + pos.y * 0.6);
    float specWave = fftVal * (1.85 + uBass * 1.4) * smoothstep(0.05, 0.75, uv.y);

    pos.z += (harmonic1 * 0.32 + harmonic2 * 0.22) * (0.45 + uMid * 1.1) + specWave;

    vEnergy = clamp(fftVal * 0.75 + uBass * 0.35, 0.0, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  uniform vec3 uPrimaryColor;
  uniform vec3 uSecondaryColor;
  uniform float uTime;
  uniform float uBass;
  uniform float uHigh;
  varying vec2 vUv;
  varying float vEnergy;

  void main() {
    float gridX = abs(fract(vUv.x * 36.0 - 0.5) - 0.5) / max(0.001, fwidth(vUv.x * 36.0));
    float gridY = abs(fract(vUv.y * 22.0 - 0.5) - 0.5) / max(0.001, fwidth(vUv.y * 22.0));
    float wire = 1.0 - min(min(gridX, gridY), 1.0);

    vec3 obsidian = vec3(0.039, 0.047, 0.059);
    vec3 moodTint = mix(uPrimaryColor, uSecondaryColor, smoothstep(0.15, 0.85, vUv.x + sin(uTime * 0.2) * 0.15));

    float horizonMask = smoothstep(0.0, 0.55, vUv.y) * smoothstep(1.0, 0.25, vUv.y);
    float specGlow = smoothstep(0.06, 0.9, vEnergy) * (0.14 + uBass * 0.22);
    float lineStrength = wire * (0.08 + vEnergy * 0.2 + uHigh * 0.12) * horizonMask;

    vec3 color = obsidian + moodTint * (specGlow * horizonMask * 0.55 + lineStrength);
    float alpha = clamp(0.16 + specGlow * 0.45 + lineStrength * 0.85, 0.0, 0.68) * horizonMask;

    gl_FragColor = vec4(color, alpha);
  }
`;

export function MoodReactiveBackgroundCanvas({
  regionalMood,
  activeStationId,
  listenerRegion,
  isAudioActive,
}: MoodReactiveBackgroundCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const targetsRef = useRef(
    computePaletteTargets(regionalMood, activeStationId, listenerRegion)
  );
  const isAudioActiveRef = useRef(isAudioActive);

  useEffect(() => {
    targetsRef.current = computePaletteTargets(
      regionalMood,
      activeStationId,
      listenerRegion
    );
  }, [regionalMood, activeStationId, listenerRegion]);

  useEffect(() => {
    isAudioActiveRef.current = isAudioActive;
  }, [isAudioActive]);

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isSoftwareGl = detectSoftwareWebGL();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: true,
        powerPreference: 'low-power',
      });
    } catch {
      return;
    }

    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.domElement.className = 'block h-full w-full';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      48,
      Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight),
      0.1,
      60
    );
    camera.position.set(0, 3.6, 8.2);
    camera.lookAt(0, -0.4, -3.2);

    const texWidth = 64;
    const texData = new Uint8Array(texWidth * 4);
    const fftTexture = new THREE.DataTexture(
      texData,
      texWidth,
      1,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    fftTexture.magFilter = THREE.LinearFilter;
    fftTexture.minFilter = THREE.LinearFilter;
    fftTexture.needsUpdate = true;

    const initPalette = targetsRef.current;
    const uniforms = {
      uFftTex: { value: fftTexture },
      uTime: { value: 0 },
      uBass: { value: 0.08 },
      uMid: { value: 0.06 },
      uHigh: { value: 0.05 },
      uPrimaryColor: {
        value: new THREE.Color(
          initPalette.primary[0] / 255,
          initPalette.primary[1] / 255,
          initPalette.primary[2] / 255
        ),
      },
      uSecondaryColor: {
        value: new THREE.Color(
          initPalette.secondary[0] / 255,
          initPalette.secondary[1] / 255,
          initPalette.secondary[2] / 255
        ),
      },
    };

    const geometry = new THREE.PlaneGeometry(24, 15, 72, 32);
    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
    });

    const horizonMesh = new THREE.Mesh(geometry, material);
    horizonMesh.rotation.x = -Math.PI * 0.43;
    horizonMesh.position.set(0, -1.65, -2.8);
    scene.add(horizonMesh);

    const disposables: Array<{ dispose: () => void }> = [
      geometry,
      material,
      fftTexture,
    ];

    const onResize = () => {
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    window.addEventListener('resize', onResize);

    let freqData = new Uint8Array(1024);
    const smoothBins = new Float32Array(texWidth);
    const targetPrim = new THREE.Color();
    const targetSec = new THREE.Color();
    let smoothBass = 0.08;
    let smoothMid = 0.06;
    let smoothHigh = 0.05;
    let disposed = false;
    let contextLost = false;
    let rafId = 0;
    let swTimerId = 0;
    let lastTime = performance.now();

    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
    };
    const onContextRestored = () => {
      contextLost = false;
      fftTexture.needsUpdate = true;
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const gl = renderer.getContext() as WebGL2RenderingContext;
    const afterDraw = (next: () => void) => {
      if (disposed) return;
      if (typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed || !sync) return;
          const status = gl.clientWaitSync(sync, 0, 0);
          if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
            gl.deleteSync(sync);
            swTimerId = window.setTimeout(next, 90);
          } else {
            swTimerId = window.setTimeout(poll, 20);
          }
        };
        swTimerId = window.setTimeout(poll, 20);
      } else {
        swTimerId = window.setTimeout(next, 90);
      }
    };

    const tick = () => {
      if (disposed) return;
      if (contextLost) {
        if (!prefersReducedMotion) {
          rafId = window.requestAnimationFrame(tick);
        }
        return;
      }

      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const palette = targetsRef.current;
      targetPrim.setRGB(
        palette.primary[0] / 255,
        palette.primary[1] / 255,
        palette.primary[2] / 255
      );
      targetSec.setRGB(
        palette.secondary[0] / 255,
        palette.secondary[1] / 255,
        palette.secondary[2] / 255
      );
      uniforms.uPrimaryColor.value.lerp(targetPrim, prefersReducedMotion ? 1 : 0.04);
      uniforms.uSecondaryColor.value.lerp(targetSec, prefersReducedMotion ? 1 : 0.04);

      const analyser = isAudioActiveRef.current ? synthEngine.getAnalyser() : null;
      let targetBass = 0.07;
      let targetMid = 0.05;
      let targetHigh = 0.04;

      if (analyser) {
        if (freqData.length !== analyser.frequencyBinCount) {
          freqData = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(freqData);
        let bSum = 0;
        for (let i = 1; i <= 14 && i < freqData.length; i++) bSum += freqData[i];
        let mSum = 0;
        for (let i = 15; i <= 75 && i < freqData.length; i++) mSum += freqData[i];
        let hSum = 0;
        for (let i = 76; i <= 210 && i < freqData.length; i++) hSum += freqData[i];
        targetBass = Math.max(0.07, bSum / (14 * 255));
        targetMid = Math.max(0.05, mSum / (61 * 255));
        targetHigh = Math.max(0.04, hSum / (135 * 255));

        for (let i = 0; i < texWidth; i++) {
          const bin = Math.min(
            freqData.length - 1,
            Math.max(1, Math.floor(Math.pow(i / (texWidth - 1), 1.4) * Math.min(360, freqData.length - 1)))
          );
          smoothBins[i] = THREE.MathUtils.damp(smoothBins[i], freqData[bin] / 255, 10, dt);
        }
      } else {
        const t = now * 0.0009;
        for (let i = 0; i < texWidth; i++) {
          const n = i / (texWidth - 1);
          const idleWave = 0.1 + 0.12 * Math.sin(n * 8.0 - t) * Math.exp(-n * 1.4);
          smoothBins[i] = THREE.MathUtils.damp(smoothBins[i], idleWave, 5, dt);
        }
      }

      for (let i = 0; i < texWidth; i++) {
        const b = Math.max(0, Math.min(255, Math.round(smoothBins[i] * 255)));
        const idx = i * 4;
        texData[idx] = b;
        texData[idx + 1] = b;
        texData[idx + 2] = b;
        texData[idx + 3] = 255;
      }
      fftTexture.needsUpdate = true;

      smoothBass = lerp(smoothBass, targetBass, 0.14);
      smoothMid = lerp(smoothMid, targetMid, 0.14);
      smoothHigh = lerp(smoothHigh, targetHigh, 0.14);

      uniforms.uTime.value = prefersReducedMotion ? 0 : now * 0.001;
      uniforms.uBass.value = smoothBass;
      uniforms.uMid.value = smoothMid;
      uniforms.uHigh.value = smoothHigh;

      renderer.render(scene, camera);

      if (prefersReducedMotion) return;
      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (prefersReducedMotion || isSoftwareGl) {
      tick();
    } else {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (swTimerId) window.clearTimeout(swTimerId);
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 h-full w-full bg-[#0A0C0F]"
    />
  );
}
