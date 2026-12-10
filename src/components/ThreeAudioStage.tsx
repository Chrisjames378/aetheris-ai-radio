import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Maximize2,
  Minimize2,
  RotateCw,
} from 'lucide-react';
import { synthEngine } from '../audio/HybridSynthEngine';
import { StationGenre, StemKey, SynthPatch } from '../types/radio';

interface ThreeAudioStageProps {
  stationId: StationGenre;
  stationName: string;
  genreLabel: string;
  patch: SynthPatch;
  isAudioActive: boolean;
  isStreamActive?: boolean;
  externalAnalyser?: AnalyserNode | null;
  currentBar: number;
  currentStep: number;
}

type CameraPresetId = 'stage' | 'front' | 'overhead' | 'booth';

interface CameraPreset {
  id: CameraPresetId;
  label: string;
  position: [number, number, number];
  target: [number, number, number];
}

const CAMERA_PRESETS: CameraPreset[] = [
  { id: 'stage', label: 'Stage', position: [4.8, 3.6, 6.2], target: [0, 0.85, 0] },
  { id: 'front', label: 'Front', position: [0, 2.35, 7.2], target: [0, 0.9, 0] },
  { id: 'overhead', label: 'Overhead', position: [0.05, 8.6, 2.2], target: [0, 0.4, 0] },
  { id: 'booth', label: 'DJ Booth', position: [2.5, 1.75, 3.45], target: [0, 0.95, 0] },
];

const GENRE_THEMES: Record<
  StationGenre,
  { primary: number; secondary: number; rim: number; hexPrimary: string }
> = {
  witchhouse: { primary: 0xf59e0b, secondary: 0xfb7185, rim: 0xd97706, hexPrimary: '#F59E0B' },
  wave: { primary: 0x22d3ee, secondary: 0xf472b6, rim: 0x0ea5e9, hexPrimary: '#22D3EE' },
  future_garage: { primary: 0x10b981, secondary: 0xfbbf24, rim: 0x14b8a6, hexPrimary: '#10B981' },
  progressive_trance: { primary: 0xa78bfa, secondary: 0x22d3ee, rim: 0x8b5cf6, hexPrimary: '#A78BFA' },
};

const STEM_COLORS: Record<StemKey, number> = {
  drums: 0xf59e0b,
  bass: 0x10b981,
  lead: 0x22d3ee,
  pad: 0xa78bfa,
};

// Module-level preallocated scratch objects (zero GC pressure inside render tick)
const _mat4 = new THREE.Matrix4();
const _vec3Pos = new THREE.Vector3();
const _vec3Scale = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _color = new THREE.Color();
const _colorPrimary = new THREE.Color();
const _colorSecondary = new THREE.Color();
const _targetCamPos = new THREE.Vector3();
const _targetLookAt = new THREE.Vector3();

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

function createStageFloorTexture(accentHex: string): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#090b0f';
    ctx.fillRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const rad = ctx.createRadialGradient(cx, cy, 12, cx, cy, size * 0.48);
    rad.addColorStop(0, 'rgba(255,255,255,0.06)');
    rad.addColorStop(0.55, 'rgba(255,255,255,0.02)');
    rad.addColorStop(1, 'rgba(9,11,15,0)');
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, size, size);

    // Subtle concentric meter rings
    [0.18, 0.34, 0.5, 0.68, 0.86].forEach((r, idx) => {
      ctx.strokeStyle = idx === 2 ? accentHex : 'rgba(255,255,255,0.12)';
      ctx.globalAlpha = idx === 2 ? 0.32 : 0.22;
      ctx.lineWidth = idx === 2 ? 2 : 1;
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.48 * r, 0, Math.PI * 2);
      ctx.stroke();
    });

    // Crosshairs & 16 radial step spokes
    for (let s = 0; s < 16; s++) {
      const ang = (s / 16) * Math.PI * 2;
      ctx.strokeStyle = s % 4 === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.06)';
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * 32, cy + Math.sin(ang) * 32);
      ctx.lineTo(cx + Math.cos(ang) * (size * 0.46), cy + Math.sin(ang) * (size * 0.46));
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function ThreeAudioStage({
  stationId,
  stationName,
  genreLabel,
  patch,
  isAudioActive,
  isStreamActive = false,
  externalAnalyser = null,
  currentBar,
  currentStep,
}: ThreeAudioStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);

  const [activePreset, setActivePreset] = useState<CameraPresetId>('stage');
  const [autoRotate, setAutoRotate] = useState(true);
  const [isExpanded, setIsExpanded] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [isSoftwareRenderer, setIsSoftwareRenderer] = useState(false);

  const livePropsRef = useRef({
    stationId,
    patch,
    isAudioActive,
    isStreamActive,
    externalAnalyser,
    currentBar,
    currentStep,
    autoRotate,
  });

  livePropsRef.current = {
    stationId,
    patch,
    isAudioActive,
    isStreamActive,
    externalAnalyser,
    currentBar,
    currentStep,
    autoRotate,
  };

  const cameraMoveRef = useRef<{
    active: boolean;
    pos: [number, number, number];
    target: [number, number, number];
  }>({
    active: false,
    pos: CAMERA_PRESETS[0].position,
    target: CAMERA_PRESETS[0].target,
  });

  const handleSelectPreset = (preset: CameraPreset) => {
    setActivePreset(preset.id);
    cameraMoveRef.current = {
      active: true,
      pos: preset.position,
      target: preset.target,
    };
  };

  const handleToggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen().catch(() => setIsExpanded(false));
      setIsExpanded(false);
    } else if (el.requestFullscreen) {
      el.requestFullscreen()
        .then(() => setIsExpanded(true))
        .catch(() => setIsExpanded((prev) => !prev));
    } else {
      setIsExpanded((prev) => !prev);
    }
  };

  useEffect(() => {
    const onFsChange = () => {
      setIsExpanded(document.fullscreenElement === containerRef.current);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const host = mountRef.current;
    if (!host) return;

    const isSoftwareGl = detectSoftwareWebGL();
    setIsSoftwareRenderer(isSoftwareGl);
    if (isSoftwareGl) {
      setAutoRotate(false);
    }

    const disposables: { dispose: () => void }[] = [];
    const width = Math.max(320, host.clientWidth || 800);
    const height = Math.max(240, host.clientHeight || 380);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: isSoftwareGl ? 'default' : 'high-performance',
    });
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = !isSoftwareGl;
    if (!isSoftwareGl) {
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x090b0f);
    scene.fog = new THREE.FogExp2(0x090b0f, 0.044);

    // PMREM Environment lighting for metallic PBR reflections
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.72;
    roomEnv.dispose();
    pmrem.dispose();
    disposables.push(envTarget);

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 80);
    camera.position.set(...CAMERA_PRESETS[0].position);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...CAMERA_PRESETS[0].target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minDistance = 2.8;
    controls.maxDistance = 14.5;
    controls.autoRotate = !isSoftwareGl && livePropsRef.current.autoRotate;
    controls.autoRotateSpeed = 0.45;
    controls.update();

    const onControlStart = () => {
      cameraMoveRef.current.active = false;
    };
    controls.addEventListener('start', onControlStart);

    // Lighting setup
    const hemiLight = new THREE.HemisphereLight(0xa5b4fc, 0x0f1218, 0.55);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffedd5, 2.2);
    keyLight.position.set(5.5, 9.0, 5.2);
    keyLight.castShadow = !isSoftwareGl;
    if (!isSoftwareGl) {
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 24;
      keyLight.shadow.camera.left = -6.5;
      keyLight.shadow.camera.right = 6.5;
      keyLight.shadow.camera.top = 6.5;
      keyLight.shadow.camera.bottom = -6.5;
      keyLight.shadow.bias = -0.0005;
    }
    scene.add(keyLight);

    const initialTheme = GENRE_THEMES[livePropsRef.current.stationId];
    const rimLight = new THREE.DirectionalLight(initialTheme.rim, 1.35);
    rimLight.position.set(-6.0, 4.2, -5.0);
    scene.add(rimLight);

    const coreLight = new THREE.PointLight(initialTheme.primary, 2.4, 9.5, 1.6);
    coreLight.position.set(0, 1.05, 0);
    scene.add(coreLight);

    // Stage floor with procedural radial dial CanvasTexture
    const floorTex = createStageFloorTexture(initialTheme.hexPrimary);
    floorTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    disposables.push(floorTex);

    const floorGeo = new THREE.CircleGeometry(9.5, 64);
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.88,
      metalness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: 1,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.receiveShadow = !isSoftwareGl;
    scene.add(floorMesh);
    disposables.push(floorGeo, floorMat);

    // Subtle contact shadow disc beneath center totem
    const contactGeo = new THREE.CircleGeometry(1.38, 32);
    const contactMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const contactDisc = new THREE.Mesh(contactGeo, contactMat);
    contactDisc.rotation.x = -Math.PI / 2;
    contactDisc.position.y = 0.004;
    scene.add(contactDisc);
    disposables.push(contactGeo, contactMat);

    // Hero Center Totem (Composite 6-part THREE.Group, grounded bottom-center pivot y=0)
    const totemGroup = new THREE.Group();
    scene.add(totemGroup);

    const baseGeo = new THREE.CylinderGeometry(1.06, 1.2, 0.24, 8);
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x181c24,
      roughness: 0.78,
      metalness: 0.28,
    });
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.position.y = 0.12;
    baseMesh.castShadow = !isSoftwareGl;
    baseMesh.receiveShadow = !isSoftwareGl;
    totemGroup.add(baseMesh);
    disposables.push(baseGeo, baseMat);

    const collarGeo = new THREE.CylinderGeometry(0.76, 0.96, 0.18, 16);
    const collarMat = new THREE.MeshStandardMaterial({
      color: 0x242a35,
      roughness: 0.46,
      metalness: 0.58,
    });
    const collarMesh = new THREE.Mesh(collarGeo, collarMat);
    collarMesh.position.y = 0.33;
    collarMesh.castShadow = !isSoftwareGl;
    totemGroup.add(collarMesh);
    disposables.push(collarGeo, collarMat);

    const rotorGeo = new THREE.TorusGeometry(0.68, 0.052, 16, 48);
    const rotorMat = new THREE.MeshStandardMaterial({
      color: 0xd1d5db,
      roughness: 0.2,
      metalness: 0.92,
    });
    const rotorMesh = new THREE.Mesh(rotorGeo, rotorMat);
    rotorMesh.position.y = 0.96;
    rotorMesh.rotation.x = Math.PI * 0.42;
    rotorMesh.castShadow = !isSoftwareGl;
    totemGroup.add(rotorMesh);
    disposables.push(rotorGeo, rotorMat);

    const gyroGeo = new THREE.TorusGeometry(0.46, 0.032, 12, 36);
    const gyroMat = new THREE.MeshStandardMaterial({
      color: initialTheme.secondary,
      emissive: initialTheme.secondary,
      emissiveIntensity: 0.55,
      roughness: 0.26,
      metalness: 0.8,
    });
    const gyroMesh = new THREE.Mesh(gyroGeo, gyroMat);
    gyroMesh.position.y = 0.98;
    gyroMesh.rotation.y = Math.PI * 0.25;
    totemGroup.add(gyroMesh);
    disposables.push(gyroGeo, gyroMat);

    const crystalGeo = new THREE.OctahedronGeometry(0.32, 0);
    const crystalMat = new THREE.MeshPhysicalMaterial({
      color: initialTheme.primary,
      emissive: initialTheme.primary,
      emissiveIntensity: 0.7,
      roughness: 0.09,
      metalness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    const crystalMesh = new THREE.Mesh(crystalGeo, crystalMat);
    crystalMesh.position.y = 0.98;
    crystalMesh.castShadow = !isSoftwareGl;
    totemGroup.add(crystalMesh);
    disposables.push(crystalGeo, crystalMat);

    const spireGeo = new THREE.ConeGeometry(0.14, 0.26, 8);
    const spireMat = new THREE.MeshStandardMaterial({
      color: 0xe5e7eb,
      roughness: 0.24,
      metalness: 0.88,
    });
    const spireMesh = new THREE.Mesh(spireGeo, spireMat);
    spireMesh.position.y = 1.56;
    spireMesh.rotation.x = Math.PI;
    totemGroup.add(spireMesh);
    disposables.push(spireGeo, spireMat);

    // 64-Bar Instanced Frequency Horizon Ring
    const BAR_COUNT = 64;
    const barGeo = new THREE.BoxGeometry(0.15, 1, 0.24);
    barGeo.translate(0, 0.5, 0); // Pivot at bottom edge
    const barMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.34,
      metalness: 0.62,
      emissive: 0x0d1117,
      emissiveIntensity: 0.35,
    });
    const barMesh = new THREE.InstancedMesh(barGeo, barMat, BAR_COUNT);
    barMesh.castShadow = !isSoftwareGl;
    barMesh.receiveShadow = !isSoftwareGl;
    barMesh.frustumCulled = false;

    const barHeights = new Float32Array(BAR_COUNT);
    for (let i = 0; i < BAR_COUNT; i++) {
      barHeights[i] = 0.16;
      const angle = (i / BAR_COUNT) * Math.PI * 2;
      _vec3Pos.set(Math.cos(angle) * 4.2, 0.005, Math.sin(angle) * 4.2);
      _euler.set(0, -angle + Math.PI / 2, 0);
      _quat.setFromEuler(_euler);
      _vec3Scale.set(1, 0.16, 1);
      _mat4.compose(_vec3Pos, _quat, _vec3Scale);
      barMesh.setMatrixAt(i, _mat4);
      _color.setHex(initialTheme.primary);
      barMesh.setColorAt(i, _color);
    }
    barMesh.instanceMatrix.needsUpdate = true;
    if (barMesh.instanceColor) barMesh.instanceColor.needsUpdate = true;
    barMesh.computeBoundingSphere();
    scene.add(barMesh);
    disposables.push(barGeo, barMat);

    // 4 Composite 3D Stem Satellites (drums, bass, lead, pad)
    const STEMS: StemKey[] = ['drums', 'bass', 'lead', 'pad'];
    const satelliteMap = {} as Record<
      StemKey,
      {
        group: THREE.Group;
        coreMat: THREE.MeshStandardMaterial;
        ring: THREE.Mesh;
        beacon: THREE.Mesh;
        beaconMat: THREE.MeshBasicMaterial;
        curPos: THREE.Vector3;
      }
    >;

    const satCoreGeo = new THREE.IcosahedronGeometry(0.16, 0);
    const satRingGeo = new THREE.TorusGeometry(0.24, 0.022, 10, 28);
    const satBeaconGeo = new THREE.CircleGeometry(0.28, 24);
    disposables.push(satCoreGeo, satRingGeo, satBeaconGeo);

    STEMS.forEach((stem) => {
      const hex = STEM_COLORS[stem];
      const group = new THREE.Group();
      scene.add(group);

      const coreMat = new THREE.MeshStandardMaterial({
        color: hex,
        emissive: hex,
        emissiveIntensity: 0.45,
        roughness: 0.25,
        metalness: 0.72,
      });
      const coreMesh = new THREE.Mesh(satCoreGeo, coreMat);
      coreMesh.castShadow = !isSoftwareGl;
      group.add(coreMesh);

      const ringMat = new THREE.MeshStandardMaterial({
        color: 0xe5e7eb,
        roughness: 0.24,
        metalness: 0.88,
      });
      const ringMesh = new THREE.Mesh(satRingGeo, ringMat);
      ringMesh.rotation.x = Math.PI * 0.35;
      group.add(ringMesh);

      const beaconMat = new THREE.MeshBasicMaterial({
        color: hex,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      });
      const beaconMesh = new THREE.Mesh(satBeaconGeo, beaconMat);
      beaconMesh.rotation.x = -Math.PI / 2;
      scene.add(beaconMesh);

      disposables.push(coreMat, ringMat, beaconMat);

      satelliteMap[stem] = {
        group,
        coreMat,
        ring: ringMesh,
        beacon: beaconMesh,
        beaconMat,
        curPos: new THREE.Vector3(0, 0.8, -1.2),
      };
    });

    // Harmonic Particle Cloud (220 points)
    const PARTICLE_COUNT = 220;
    const pPositions = new Float32Array(PARTICLE_COUNT * 3);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const r = 1.8 + Math.random() * 4.4;
      const theta = Math.random() * Math.PI * 2;
      pPositions[i * 3] = Math.cos(theta) * r;
      pPositions[i * 3 + 1] = 0.25 + Math.random() * 2.8;
      pPositions[i * 3 + 2] = Math.sin(theta) * r;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
    const pMat = new THREE.PointsMaterial({
      color: initialTheme.primary,
      size: 0.045,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const particleCloud = new THREE.Points(pGeo, pMat);
    scene.add(particleCloud);
    disposables.push(pGeo, pMat);

    // ResizeObserver for crisp responsive viewport
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(320, Math.floor(entry.contentRect.width));
      const h = Math.max(240, Math.floor(entry.contentRect.height));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    });
    resizeObserver.observe(host);

    const freqBins = new Uint8Array(1024);
    let lastStationSeen = livePropsRef.current.stationId;
    let lastTime = performance.now();
    let bassEnergySmooth = 0;
    let trebleEnergySmooth = 0;
    let rafId = 0;
    let swTimerId = 0;
    let disposed = false;

    const afterDraw = (done: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const fence = typeof gl.fenceSync === 'function'
        ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
        : null;
      if (!fence) {
        swTimerId = window.setTimeout(done, 80);
        return;
      }
      gl.flush();
      const poll = () => {
        if (disposed) {
          gl.deleteSync(fence);
          return;
        }
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.CONDITION_SATISFIED || status === gl.ALREADY_SIGNALED) {
          gl.deleteSync(fence);
          swTimerId = window.setTimeout(done, 80);
        } else {
          swTimerId = window.setTimeout(poll, 16);
        }
      };
      swTimerId = window.setTimeout(poll, 0);
    };

    const tick = () => {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const props = livePropsRef.current;
      const theme = GENRE_THEMES[props.stationId];

      // Update station palette accents when station switches
      if (props.stationId !== lastStationSeen) {
        lastStationSeen = props.stationId;
        rimLight.color.setHex(theme.rim);
        coreLight.color.setHex(theme.primary);
        crystalMat.color.setHex(theme.primary);
        crystalMat.emissive.setHex(theme.primary);
        gyroMat.color.setHex(theme.secondary);
        gyroMat.emissive.setHex(theme.secondary);
        pMat.color.setHex(theme.primary);
      }

      // Smooth damped camera preset transitions
      if (cameraMoveRef.current.active) {
        _targetCamPos.set(...cameraMoveRef.current.pos);
        _targetLookAt.set(...cameraMoveRef.current.target);
        camera.position.x = THREE.MathUtils.damp(camera.position.x, _targetCamPos.x, 5, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _targetCamPos.y, 5, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _targetCamPos.z, 5, dt);
        controls.target.x = THREE.MathUtils.damp(controls.target.x, _targetLookAt.x, 5, dt);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, _targetLookAt.y, 5, dt);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, _targetLookAt.z, 5, dt);
        if (
          camera.position.distanceTo(_targetCamPos) < 0.025 &&
          controls.target.distanceTo(_targetLookAt) < 0.025
        ) {
          cameraMoveRef.current.active = false;
        }
      }

      controls.autoRotate = !isSoftwareGl && props.autoRotate;
      controls.update();

      // Acquire live FFT or compute gentle idle pulse
      const analyser =
        props.isStreamActive && props.externalAnalyser
          ? props.externalAnalyser
          : props.isAudioActive
            ? synthEngine.getAnalyser()
            : null;
      const anyPlaying = (props.isAudioActive || props.isStreamActive) && analyser !== null;

      let bassSum = 0;
      let trebleSum = 0;
      if (anyPlaying && analyser) {
        analyser.getByteFrequencyData(freqBins);
        for (let b = 1; b < 14; b++) bassSum += freqBins[b] / 255;
        for (let b = 90; b < 240; b++) trebleSum += freqBins[b] / 255;
        bassSum /= 13;
        trebleSum /= 150;
      } else {
        const beatPhase = (now * 0.001) * (props.patch.bpm / 60);
        bassSum = 0.14 + Math.sin(beatPhase * Math.PI) * 0.08;
        trebleSum = 0.12 + Math.cos(beatPhase * Math.PI * 0.5) * 0.06;
      }

      bassEnergySmooth = THREE.MathUtils.damp(bassEnergySmooth, bassSum, 12, dt);
      trebleEnergySmooth = THREE.MathUtils.damp(trebleEnergySmooth, trebleSum, 10, dt);

      // Update Center Totem dynamics
      const bpmMul = props.patch.bpm / 110;
      rotorMesh.rotation.z += dt * 0.55 * bpmMul;
      gyroMesh.rotation.x += dt * 0.4 * bpmMul;
      gyroMesh.rotation.y += dt * 0.65 * bpmMul;
      crystalMesh.rotation.y += dt * (0.45 + bassEnergySmooth * 1.6);
      const crystalScale = 1 + bassEnergySmooth * 0.42;
      crystalMesh.scale.setScalar(crystalScale);
      crystalMesh.position.y = 0.98 + Math.sin(now * 0.0022) * 0.04;
      crystalMat.emissiveIntensity = 0.55 + bassEnergySmooth * 1.45;
      coreLight.intensity = 1.6 + bassEnergySmooth * 3.8;

      // Update 64 Instanced Frequency Horizon Bars
      _colorPrimary.setHex(theme.primary);
      _colorSecondary.setHex(theme.secondary);
      for (let i = 0; i < BAR_COUNT; i++) {
        let targetH = 0.16;
        if (anyPlaying && analyser) {
          const bin = Math.min(
            freqBins.length - 1,
            Math.floor(Math.pow(i / BAR_COUNT, 1.45) * 320)
          );
          targetH = 0.12 + (freqBins[bin] / 255) * 1.75;
        } else {
          const wave =
            Math.sin((i / BAR_COUNT) * Math.PI * 4 + now * 0.0014 * bpmMul) * 0.5 + 0.5;
          targetH = 0.14 + wave * 0.24;
        }
        barHeights[i] = THREE.MathUtils.damp(barHeights[i], targetH, 14, dt);

        const angle = (i / BAR_COUNT) * Math.PI * 2;
        _vec3Pos.set(Math.cos(angle) * 4.2, 0.005, Math.sin(angle) * 4.2);
        _euler.set(0, -angle + Math.PI / 2, 0);
        _quat.setFromEuler(_euler);
        _vec3Scale.set(1, barHeights[i], 1);
        _mat4.compose(_vec3Pos, _quat, _vec3Scale);
        barMesh.setMatrixAt(i, _mat4);

        const tColor = Math.min(1, Math.max(0, (barHeights[i] - 0.15) / 1.4));
        _color.copy(_colorPrimary).lerp(_colorSecondary, tColor);
        barMesh.setColorAt(i, _color);
      }
      barMesh.instanceMatrix.needsUpdate = true;
      if (barMesh.instanceColor) barMesh.instanceColor.needsUpdate = true;

      // Update 4 Composite 3D Stem Satellites from live PannerNode vectors
      const vectors = synthEngine.getLivePannerVectors();
      const stepIdx = ((props.currentStep % 16) + 16) % 16;
      const barIdx = ((props.currentBar % 4) + 4) % 4;
      const stemHit: Record<StemKey, boolean> = {
        drums:
          anyPlaying &&
          ((props.patch.steps.kick[stepIdx] ?? 0) > 0.1 ||
            (props.patch.steps.snare[stepIdx] ?? 0) > 0.1 ||
            (props.patch.steps.hat[stepIdx] ?? 0) > 0.1),
        bass: anyPlaying && props.patch.steps.bass[stepIdx] !== null,
        lead: anyPlaying && props.patch.steps.lead[stepIdx] !== null,
        pad: anyPlaying && Boolean(props.patch.steps.padChords?.[barIdx]?.length),
      };

      STEMS.forEach((stem, sIdx) => {
        const sat = satelliteMap[stem];
        const vec = vectors[stem];
        const tx = vec.x * 3.1;
        const ty = Math.max(0.32, 0.85 + vec.y * 0.95);
        const tz = vec.z * 3.1;

        sat.curPos.x = THREE.MathUtils.damp(sat.curPos.x, tx, 8, dt);
        sat.curPos.y = THREE.MathUtils.damp(sat.curPos.y, ty, 8, dt);
        sat.curPos.z = THREE.MathUtils.damp(sat.curPos.z, tz, 8, dt);

        sat.group.position.copy(sat.curPos);
        sat.ring.rotation.y += dt * (1.2 + sIdx * 0.25);

        const targetEmissive = stemHit[stem] ? 1.55 : 0.38;
        sat.coreMat.emissiveIntensity = THREE.MathUtils.damp(
          sat.coreMat.emissiveIntensity,
          targetEmissive,
          12,
          dt
        );
        const satScale = stemHit[stem] ? 1.24 : 1.0;
        sat.group.scale.setScalar(
          THREE.MathUtils.damp(sat.group.scale.x, satScale, 12, dt)
        );

        sat.beacon.position.set(sat.curPos.x, 0.015, sat.curPos.z);
        sat.beaconMat.opacity = stemHit[stem] ? 0.55 : 0.2;
      });

      // Harmonic Particle Cloud drift
      particleCloud.rotation.y += dt * (0.08 + trebleEnergySmooth * 0.35);
      pMat.opacity = 0.35 + trebleEnergySmooth * 0.55;

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (isSoftwareGl) {
      tick();
    } else {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (swTimerId) window.clearTimeout(swTimerId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, []);

  const anyPlaying = isAudioActive || isStreamActive;

  return (
    <section
      ref={containerRef}
      aria-label="Interactive 3D Audio-Reactive Stage"
      className={`relative overflow-hidden rounded-lg border border-white/10 bg-[#090B0F] ${
        isExpanded ? 'fixed inset-0 z-50 rounded-none border-0' : 'h-[380px] sm:h-[430px]'
      }`}
    >
      {/* Isolated WebGL mount (zero React children inside) */}
      <div
        ref={mountRef}
        className="h-full w-full"
        aria-label={`3D reactive soundstage for ${stationName}`}
      />

      {/* Minimal non-blurred corner readout (typography only, pointer-events-none) */}
      <div className="pointer-events-none absolute left-4 top-3.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
        <span className="font-display font-semibold text-[#F1F3F5]">
          {stationName}
        </span>
        <span className="text-[#6E7781]" aria-hidden="true">·</span>
        <span className="font-mono text-amber-400 tabular-nums">
          {patch.bpm} BPM
        </span>
        <span className="text-[#6E7781]" aria-hidden="true">·</span>
        <span className="text-[#9CA3AF]">
          {genreLabel}
        </span>
        <span className="text-[#6E7781]" aria-hidden="true">·</span>
        <span className="font-mono text-[11px] text-[#8B949E]">
          {anyPlaying ? 'Live FFT + 3D Panner Sync' : 'Standby Orbit'}
          {isSoftwareRenderer ? ' (SW)' : ''}
        </span>
      </div>

      {/* Single Collapsible Bottom Control Dock (no backdrop-blur over WebGL) */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex max-w-[95%] flex-col items-center">
        {controlsCollapsed ? (
          <button
            type="button"
            onClick={() => setControlsCollapsed(false)}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-[#0B0D11]/92 px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:border-white/30 hover:text-[#F1F3F5]"
          >
            <Camera className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            <span>Stage Controls</span>
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : (
          <div className="flex flex-wrap items-center justify-center gap-1.5 rounded-md border border-white/14 bg-[#0B0D11]/92 px-2.5 py-1.5 text-xs">
            <div
              role="group"
              aria-label="3D stage camera presets"
              className="flex flex-wrap items-center gap-1"
            >
              {CAMERA_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset)}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    activePreset === preset.id
                      ? 'bg-amber-500 text-[#0A0C0F] font-semibold'
                      : 'text-[#9CA3AF] hover:bg-white/8 hover:text-[#F1F3F5]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <span className="mx-1 h-4 w-px bg-white/12" aria-hidden="true" />

            <button
              type="button"
              onClick={() => setAutoRotate((v) => !v)}
              disabled={isSoftwareRenderer}
              title={
                isSoftwareRenderer
                  ? 'Auto-orbit disabled on software WebGL'
                  : 'Toggle camera auto-orbit'
              }
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap disabled:opacity-40 ${
                autoRotate && !isSoftwareRenderer
                  ? 'bg-white/12 text-amber-300'
                  : 'text-[#9CA3AF] hover:bg-white/8 hover:text-[#F1F3F5]'
              }`}
            >
              <RotateCw className="h-3 w-3" aria-hidden="true" />
              <span>Orbit</span>
            </button>

            <button
              type="button"
              onClick={handleToggleFullscreen}
              title={isExpanded ? 'Exit full stage' : 'Expand 3D stage'}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-[#9CA3AF] hover:bg-white/8 hover:text-[#F1F3F5] whitespace-nowrap"
            >
              {isExpanded ? (
                <Minimize2 className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-3 w-3" aria-hidden="true" />
              )}
              <span>{isExpanded ? 'Exit' : 'Expand'}</span>
            </button>

            <button
              type="button"
              onClick={() => setControlsCollapsed(true)}
              aria-label="Hide stage controls"
              title="Collapse stage controls"
              className="inline-flex items-center rounded p-1 text-[#8B949E] hover:bg-white/8 hover:text-[#F1F3F5]"
            >
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
