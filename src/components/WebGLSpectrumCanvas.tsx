import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { synthEngine } from '../audio/HybridSynthEngine';
import { StationGenre } from '../types/radio';

interface WebGLSpectrumCanvasProps {
  stationId: StationGenre;
  bpm: number;
  filterCutoff: number;
  isAudioActive: boolean;
  isStreamActive: boolean;
  externalAnalyser: AnalyserNode | null;
}

const GENRE_ACCENTS: Record<
  StationGenre,
  { primary: string; secondary: string; crest: string }
> = {
  witchhouse: { primary: '#F59E0B', secondary: '#FB7185', crest: '#FEF3C7' },
  wave: { primary: '#38BDF8', secondary: '#A78BFA', crest: '#E0F2FE' },
  future_garage: { primary: '#10B981', secondary: '#FBBF24', crest: '#ECFDF5' },
  progressive_trance: { primary: '#A78BFA', secondary: '#38BDF8', crest: '#F3E8FF' },
};

const STREAM_ACCENT = {
  primary: '#10B981',
  secondary: '#38BDF8',
  crest: '#ECFDF5',
};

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
  uniform float uActive;
  varying vec2 vUv;
  varying float vAmp;
  varying float vPeak;
  varying float vFlash;
  varying float vDepth;

  void main() {
    vUv = uv;
    vec3 pos = position;

    // Sample logarithmic frequency spectrum along X: R=live, G=peakHold, B=peakFlash
    float freqCoord = clamp(pow(uv.x, 1.35), 0.01, 0.99);
    vec4 fftSample = texture2D(uFftTex, vec2(freqCoord, 0.5));
    float fftVal = fftSample.r;
    float peakVal = fftSample.g;
    float flashVal = fftSample.b;

    float rowAtten = smoothstep(0.0, 0.18, uv.y) * (1.0 - uv.y * 0.42);
    float ridge = sin(uv.x * 18.0 - uTime * 1.8 + uv.y * 9.0) * 0.055 * (0.35 + uActive * 0.65);

    float elevation = (fftVal * (1.35 + uBass * 0.65) + ridge) * rowAtten;
    pos.z += elevation;

    vAmp = clamp(fftVal, 0.0, 1.0);
    vPeak = clamp(peakVal, 0.0, 1.0);
    vFlash = clamp(flashVal, 0.0, 1.0);
    vDepth = uv.y;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  uniform vec3 uPrimaryColor;
  uniform vec3 uSecondaryColor;
  uniform vec3 uCrestColor;
  uniform float uTime;
  uniform float uActive;
  varying vec2 vUv;
  varying float vAmp;
  varying float vPeak;
  varying float vFlash;
  varying float vDepth;

  void main() {
    // 3D perspective frequency grid lines
    float gridX = abs(fract(vUv.x * 32.0 - 0.5) - 0.5) / max(0.001, fwidth(vUv.x * 32.0));
    float gridY = abs(fract(vUv.y * 16.0 - 0.5) - 0.5) / max(0.001, fwidth(vUv.y * 16.0));
    float line = 1.0 - min(min(gridX, gridY), 1.0);

    vec3 baseCol = vec3(0.035, 0.043, 0.055);
    float sweep = smoothstep(0.0, 1.0, vUv.x * 0.65 + sin(vUv.x * 5.0 - uTime * 0.9) * 0.15 + vAmp * 0.45);
    vec3 midCol = mix(uPrimaryColor, uSecondaryColor, sweep);
    vec3 peakCol = mix(midCol, uCrestColor, smoothstep(0.42, 0.95, vAmp + vFlash * 0.35));

    float glow = smoothstep(0.04, 0.85, vAmp) * (0.45 + 0.55 * uActive);
    // Highlight active peak-hold energy contour along the front ridges
    float peakHighlight = smoothstep(0.12, 0.88, vPeak) * (0.28 + 0.55 * vFlash) * smoothstep(0.7, 0.08, vDepth);

    vec3 col = mix(baseCol, peakCol, glow * 0.72 + line * (0.22 + vAmp * 0.68));
    col += uCrestColor * (peakHighlight * 0.38);

    // Fade distant back horizon gently into dark background
    float horizonFade = smoothstep(1.0, 0.15, vDepth);
    float alpha = clamp(0.32 + glow * 0.55 + line * 0.38 + peakHighlight * 0.2, 0.0, 1.0) * (0.4 + 0.6 * horizonFade);

    gl_FragColor = vec4(col, alpha);
  }
`;

export function WebGLSpectrumCanvas({
  stationId,
  bpm,
  filterCutoff,
  isAudioActive,
  isStreamActive,
  externalAnalyser,
}: WebGLSpectrumCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const propsRef = useRef({
    stationId,
    bpm,
    filterCutoff,
    isAudioActive,
    isStreamActive,
    externalAnalyser,
  });

  useEffect(() => {
    propsRef.current = {
      stationId,
      bpm,
      filterCutoff,
      isAudioActive,
      isStreamActive,
      externalAnalyser,
    };
  }, [stationId, bpm, filterCutoff, isAudioActive, isStreamActive, externalAnalyser]);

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
        powerPreference: isSoftwareGl ? 'low-power' : 'high-performance',
      });
    } catch {
      return;
    }

    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const rect = host.getBoundingClientRect();
    const initW = Math.max(320, Math.floor(rect.width || 640));
    const initH = Math.max(128, Math.floor(rect.height || 144));
    renderer.setSize(initW, initH, false);
    renderer.domElement.className = 'block h-32 w-full sm:h-36';
    renderer.domElement.setAttribute(
      'aria-label',
      '3D perspective WebGL frequency spectrum shader'
    );
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, initW / initH, 0.1, 40);
    camera.position.set(0, 2.55, 4.35);
    camera.lookAt(0, 0.25, -0.7);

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

    const initialAccent = propsRef.current.isStreamActive
      ? STREAM_ACCENT
      : GENRE_ACCENTS[propsRef.current.stationId] ?? GENRE_ACCENTS.witchhouse;
    const uniforms = {
      uFftTex: { value: fftTexture },
      uTime: { value: 0 },
      uBass: { value: 0.1 },
      uActive: { value: 0 },
      uPrimaryColor: { value: new THREE.Color(initialAccent.primary) },
      uSecondaryColor: { value: new THREE.Color(initialAccent.secondary) },
      uCrestColor: { value: new THREE.Color(initialAccent.crest) },
    };

    const geometry = new THREE.PlaneGeometry(8.8, 4.6, 64, 24);
    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.x = -Math.PI * 0.44;
    mesh.position.set(0, -0.25, -0.35);
    scene.add(mesh);

    // Floating 3D Peak-Hold Crest Ribbon positioned in the same local plane space
    const peakCrestCount = texWidth;
    const peakCrestPositions = new Float32Array(peakCrestCount * 3);
    for (let i = 0; i < peakCrestCount; i++) {
      const u = i / (peakCrestCount - 1);
      peakCrestPositions[i * 3] = -4.4 + u * 8.8;
      peakCrestPositions[i * 3 + 1] = -0.3;
      peakCrestPositions[i * 3 + 2] = 0.05;
    }
    const peakCrestGeo = new THREE.BufferGeometry();
    const peakCrestAttr = new THREE.BufferAttribute(peakCrestPositions, 3);
    peakCrestAttr.setUsage(THREE.DynamicDrawUsage);
    peakCrestGeo.setAttribute('position', peakCrestAttr);
    const peakCrestMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(initialAccent.crest),
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
    });
    const peakCrestLine = new THREE.Line(peakCrestGeo, peakCrestMat);
    peakCrestLine.rotation.copy(mesh.rotation);
    peakCrestLine.position.copy(mesh.position);
    peakCrestLine.frustumCulled = false;
    scene.add(peakCrestLine);

    const horizonGeo = new THREE.BufferGeometry();
    horizonGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-4.4, -0.22, -2.6, 4.4, -0.22, -2.6], 3)
    );
    const horizonMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(initialAccent.primary),
      transparent: true,
      opacity: 0.35,
    });
    const horizonLine = new THREE.Line(horizonGeo, horizonMat);
    scene.add(horizonLine);

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(240, Math.floor(entry.contentRect.width));
      const h = Math.max(112, Math.floor(entry.contentRect.height));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    resizeObserver.observe(host);

    const disposables: Array<{ dispose: () => void }> = [
      geometry,
      material,
      fftTexture,
      peakCrestGeo,
      peakCrestMat,
      horizonGeo,
      horizonMat,
    ];

    let freqBins = new Uint8Array(1024);
    const smoothBins = new Float32Array(texWidth);
    const peakBins = new Float32Array(texWidth);
    const peakTimers = new Float32Array(texWidth);
    const peakVel = new Float32Array(texWidth);
    const peakFlash = new Float32Array(texWidth);

    const targetPrimary = new THREE.Color();
    const targetSecondary = new THREE.Color();
    const targetCrest = new THREE.Color();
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
            swTimerId = window.setTimeout(next, 80);
          } else {
            swTimerId = window.setTimeout(poll, 16);
          }
        };
        swTimerId = window.setTimeout(poll, 16);
      } else {
        swTimerId = window.setTimeout(next, 80);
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

      const props = propsRef.current;
      const accent = props.isStreamActive
        ? STREAM_ACCENT
        : GENRE_ACCENTS[props.stationId] ?? GENRE_ACCENTS.witchhouse;

      targetPrimary.set(accent.primary);
      targetSecondary.set(accent.secondary);
      targetCrest.set(accent.crest);
      const colorStep = prefersReducedMotion ? 1 : 1 - Math.exp(-5.0 * dt);
      uniforms.uPrimaryColor.value.lerp(targetPrimary, colorStep);
      uniforms.uSecondaryColor.value.lerp(targetSecondary, colorStep);
      uniforms.uCrestColor.value.lerp(targetCrest, colorStep);
      horizonMat.color.copy(uniforms.uPrimaryColor.value);
      peakCrestMat.color.copy(uniforms.uCrestColor.value);

      const analyser =
        props.isStreamActive && props.externalAnalyser
          ? props.externalAnalyser
          : props.isAudioActive
            ? synthEngine.getAnalyser()
            : null;
      const anyPlaying = (props.isAudioActive || props.isStreamActive) && analyser !== null;

      let bassSum = 0;
      if (anyPlaying && analyser) {
        if (freqBins.length !== analyser.frequencyBinCount) {
          freqBins = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(freqBins);
        for (let b = 1; b < 14 && b < freqBins.length; b++) {
          bassSum += freqBins[b] / 255;
        }
        bassSum /= 13;

        for (let i = 0; i < texWidth; i++) {
          const bin = Math.min(
            freqBins.length - 1,
            Math.max(
              1,
              Math.floor(Math.pow(i / (texWidth - 1), 1.45) * Math.min(420, freqBins.length - 1))
            )
          );
          const targetVal = freqBins[bin] / 255;
          smoothBins[i] = prefersReducedMotion
            ? targetVal
            : THREE.MathUtils.damp(smoothBins[i], targetVal, 16, dt);
        }
      } else {
        const beatPhase = prefersReducedMotion ? 0 : now * 0.001 * (props.bpm / 60);
        const cutoffNorm = Math.min(1, Math.max(0.15, props.filterCutoff / 5000));
        bassSum = 0.14 + Math.sin(beatPhase * Math.PI) * 0.06;
        for (let i = 0; i < texWidth; i++) {
          const xNorm = i / (texWidth - 1);
          const rolloff = Math.exp(-xNorm / (0.28 + cutoffNorm * 0.55));
          const wave = 0.5 + 0.5 * Math.sin(xNorm * 10.0 - beatPhase * 2.2);
          const targetVal = 0.08 + rolloff * 0.24 * wave;
          smoothBins[i] = prefersReducedMotion
            ? targetVal
            : THREE.MathUtils.damp(smoothBins[i], targetVal, 8, dt);
        }
      }

      uniforms.uTime.value = prefersReducedMotion ? 0 : now * 0.001;
      uniforms.uBass.value = prefersReducedMotion
        ? bassSum
        : THREE.MathUtils.damp(uniforms.uBass.value, bassSum, 12, dt);
      uniforms.uActive.value = prefersReducedMotion
        ? anyPlaying
          ? 1
          : 0
        : THREE.MathUtils.damp(uniforms.uActive.value, anyPlaying ? 1 : 0, 8, dt);

      // Update peak-hold heights, flash energy, and floating 3D crest ribbon
      const rowAttenFront = 0.85;
      for (let i = 0; i < texWidth; i++) {
        const cur = smoothBins[i];
        if (cur >= peakBins[i]) {
          peakBins[i] = cur;
          peakTimers[i] = 20;
          peakVel[i] = 0;
          peakFlash[i] = Math.min(1, peakFlash[i] + (anyPlaying ? 0.65 : 0.18));
        } else if (peakTimers[i] > 0) {
          peakTimers[i] -= dt * 60;
          peakFlash[i] = Math.max(0.16, peakFlash[i] * 0.94);
        } else {
          peakVel[i] += 0.0007 * (dt * 60);
          peakBins[i] = Math.max(cur, peakBins[i] - peakVel[i] * (dt * 60));
          peakFlash[i] = Math.max(0, peakFlash[i] * 0.9);
        }

        const idx = i * 4;
        texData[idx] = Math.max(0, Math.min(255, Math.round(cur * 255)));
        texData[idx + 1] = Math.max(0, Math.min(255, Math.round(peakBins[i] * 255)));
        texData[idx + 2] = Math.max(0, Math.min(255, Math.round(peakFlash[i] * 255)));
        texData[idx + 3] = 255;

        // Position peak crest line slightly above the active front ridge
        const freqU = Math.min(0.99, Math.max(0.01, Math.pow(i / (texWidth - 1), 1.0 / 1.35)));
        const peakElev =
          peakBins[i] * (1.35 + uniforms.uBass.value * 0.65) * rowAttenFront + 0.08;
        peakCrestPositions[i * 3] = -4.4 + freqU * 8.8;
        peakCrestPositions[i * 3 + 1] = -0.35;
        peakCrestPositions[i * 3 + 2] = peakElev;
      }
      fftTexture.needsUpdate = true;
      peakCrestAttr.needsUpdate = true;
      peakCrestMat.opacity = anyPlaying ? 0.88 : 0.34;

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
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, []);

  return <div ref={containerRef} className="h-32 w-full sm:h-36 bg-[#090B0E]" />;
}
