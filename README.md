# Aetheris Hybrid Radio

**Aetheris Hybrid Radio** is a real-time generative electronic radio network and Web Audio synthesizer powered by a 512-model collaborative AI collective and a **Superintendent** orchestrator. Listeners can tune across four continuously evolving stations (**WitchHouse**, **Wave**, **Future Garage**, and **Progressive Trance**), inspect live collective broadcasts and station telemetry, or step directly into the Synth Studio to morph patches, sculpt stems, and override 3D binaural `PannerNode` trajectories in real time.

---

## Core Capabilities

- **4 Continuous AI Radio Stations**
  - **WitchHouse (`88.9 MHz`)**, **Wave (`94.3 MHz`)**, **Future Garage (`101.7 MHz`)**, and **Progressive Trance (`106.5 MHz`)**
  - Scheduled program blocks, live listener reaction bars, evolution history, and real-time audio spectrum visualization.
- **Custom Dual-Deck Web Audio Hybrid Synth (`src/audio/HybridSynthEngine.ts`)**
  - Four isolated stereo stems (`drums`, `bass`, `lead`, `pad`) with lookahead step scheduling across a 4-bar / 16-step matrix, sidechain ducking, waveshaper drive, hall convolver reverb, ping-pong delay, mid-side stereo widening, and master bus compression.
  - Real-time **Sound Morpher** with cross-station patch interpolation, live preview, and **B2B WebSocket Sync** across connected studio sessions.
  - **WAV Broadcast Recorder** (`src/audio/wavEncoder.ts`) for capturing studio output directly from the master bus.
- **3D HRTF Spatial Audio & Live Vector Matrix**
  - Dedicated `PannerNode` (`HRTF`) per stem (`drums`, `bass`, `lead`, `pad`) driven by Superintendent spatial modes (`static`, `orbit`, `pendulum`, `figure8`, `drift`).
  - **3D Perspective Soundstage & Manual Vector Override** (`src/components/SpatialVectorOverridePanel.tsx`) featuring a draggable 3D-perspective `<canvas>`, real-time `(x, y, z)` vectors, magnitude/azimuth readouts, and per-stem **Auto / Manual** locks that immediately preempt automated spatial trajectories.
- **512-Model Collective & Superintendent Orchestration (`server/geminiOrchestrator.ts`)**
  - Server-side Gemini orchestration assigns synthesis, timbre, rhythm, and spatial tasks across 512 specialist model nodes (`server/collectiveRegistry.ts`), streams multi-agent studio discussions, and incorporates listener feedback loops.
  - **Collective View** includes interactive node filtering, a global collective mood map (`d3` + `topojson-client`), and per-station **System Health** telemetry (latency, jitter, stability).
- **Cloud Persistence & Auth (`src/firebase.ts`, `firestore.rules`)**
  - Firebase Authentication and Firestore integration for saving/loading custom `SynthPatch` presets, radio state persistence, and listener interactions.
- **Performance Controls**
  - Top-bar toggle for the **Mood-Reactive Background Canvas** (`MoodReactiveBackgroundCanvas.tsx`) to reduce GPU load on lower-end devices while keeping audio active.

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons, Motion, D3 / TopoJSON
- **Audio DSP**: Native Web Audio API (`AudioContext`, `PannerNode` HRTF, `BiquadFilterNode`, `WaveShaperNode`, `ConvolverNode`, `DynamicsCompressorNode`, `AnalyserNode`)
- **Backend & Real-Time Sync**: Express (`server.ts`), WebSockets (`ws`), `@google/genai`
- **Persistence**: Firebase Auth & Cloud Firestore (`firebase`, `firebase-blueprint.json`, `firestore.rules`)

---

## Project Structure

```text
├── server.ts                        # Express + Vite middleware + WebSocket B2B sync & API routes
├── server/
│   ├── collectiveRegistry.ts        # 512-model AI collective & genre station seed configs
│   ├── geminiOrchestrator.ts        # Superintendent orchestration, patch synthesis & radio talk
│   └── persistence.ts               # Server-side radio state persistence helpers
├── src/
│   ├── audio/
│   │   ├── HybridSynthEngine.ts     # Dual-deck Web Audio synthesizer & per-stem HRTF spatial router
│   │   ├── automationConfig.ts      # 4-bar parameter modulation lanes
│   │   ├── patchMorpher.ts          # Real-time cross-patch interpolation engine
│   │   ├── spatialConfig.ts         # 3D stem spatial trajectories & genre stage presets
│   │   └── wavEncoder.ts            # Stereo PCM WAV encoder
│   ├── components/
│   │   ├── LiveBroadcastView.tsx    # Station tuner, spectrum visualizer, live discussions & reactions
│   │   ├── SynthStudioView.tsx      # Full patch editor, stem mixer, morpher & 16-step matrix
│   │   ├── SpatialStagePanel.tsx    # 2D top-down spatial formation editor
│   │   ├── SpatialVectorOverridePanel.tsx # 3D perspective stage canvas & manual PannerNode overrides
│   │   ├── CollectiveView.tsx       # 512-model collective explorer & station System Health metrics
│   │   ├── SuperintendentView.tsx   # Orchestrator directives, protocol state & feedback queue
│   │   └── TopBar.tsx               # Navigation, station status & background FX GPU toggle
│   ├── context/
│   │   └── RadioContext.tsx         # Client radio state, WebSocket sync & station tuning
│   └── firebase.ts                  # Firebase app, Auth & Firestore initialization
├── ARCHITECTURE.md                  # Superintendent & multi-agent orchestration architecture
├── security_spec.md                 # Security design and Firestore access rules reference
├── firebase-blueprint.json          # Firestore schema blueprint
└── firestore.rules                  # Firestore security rules
```

---

## Getting Started

### Prerequisites

- **Node.js** 20+
- A **Gemini API key** (`GEMINI_API_KEY`) for server-side Superintendent synthesis and AI collective updates

### Installation & Configuration

1. Install dependencies:
   ```bash
   npm install
   ```

2. Create a local environment file from `.env.example`:
   ```bash
   cp .env.example .env
   ```
   Set the required variables:
   - `GEMINI_API_KEY`: Server-side Gemini API key (never exposed to the client)
   - `APP_URL`: Public/development application URL

3. Start the development server (runs Express + Vite middleware on port `3000`):
   ```bash
   npm run dev
   ```

---

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Starts the Express + Vite development server via `tsx server.ts` on port `3000` |
| `npm run build` | Builds the production frontend bundle into `dist/` with Vite |
| `npm run start` | Runs the production server (`NODE_ENV=production tsx server.ts`) |
| `npm run lint` | Runs TypeScript type-checking (`tsc --noEmit`) |
| `npm run clean` | Removes `dist` and `server.js` build artifacts |

---

## Further Documentation

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — Detailed technical design of the 512-model Superintendent orchestration protocol, task scheduling, and feedback loops.
- [`security_spec.md`](./security_spec.md) — Server-side API isolation, validation, and Firebase security rule specifications.
