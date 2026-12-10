import { radioSnapshot } from './radioSnapshot';

// Keep the critical serverless read APIs independent from the long-running
// WebSocket, audio encoder, and Gemini orchestration stack.
const models = Array.from({ length: 512 }, (_, index) => {
  const i = index + 1;
  const id = `H-${String(i).padStart(3, '0')}`;
  const stations = ['witchhouse', 'wave', 'future_garage', 'progressive_trance'];
  const clusters = ['Synthesis', 'Harmonic', 'Rhythm', 'Broadcast', 'Mastering'];
  const assignedStation = stations[index % stations.length];
  const cluster = i <= 16 ? 'Superintendent' : clusters[index % clusters.length];
  return {
    id,
    codename: `Aetheris-${cluster}-${String(i).padStart(3, '0')}`,
    cluster,
    assignedStation,
    specialty: `${cluster} calibration for ${assignedStation.replace('_', ' ')}`,
    synergyWeight: Number((1 + ((i * 13) % 45) / 100).toFixed(2)),
    cyclesCompleted: 4 + ((i * 5) % 19),
    lastContribution: `Calibrated ${assignedStation.replace('_', ' ')} ${cluster.toLowerCase()} weights`,
  };
});
const { stations, stationMemory, regionalMood } = radioSnapshot;
const startedAt = Date.now();

const stationHealth = Object.fromEntries(
  Object.keys(stations).map((stationId) => [stationId, {
    stationId,
    connectedClients: 0,
    cycleSuccessCount: 0,
    cycleFailureCount: 0,
    lastCycleDurationMs: null,
    lastSuccessAt: null,
    lastErrorMessage: null,
    isSynthesizing: false,
  }])
);

function snapshot() {
  return {
    totalModels: models.length,
    superintendentName: 'Aetheris Superintendent',
    convergenceMode: 'serverless-preview',
    totalCyclesCompleted: 4,
    activeTaskForceIds: [],
    stations,
    evolutionLog: [],
    schedule: [],
    stationMemory,
    regionalMood,
    worldListeners: 0,
    serverEpochMs: Date.now(),
    autoDj: {
      enabled: false,
      intervalBars: 8,
      mode: 'mood_morph',
      lastTransitionAt: null,
      transitionStyle: 'harmonic_blend',
      autoProduceTracks: false,
      activeDjPersona: 'Aetheris Desk',
      activeDjModelId: 'H-001',
      lastDjAction: 'Serverless radio preview online',
      lastProductionAt: null,
      tracksProducedCount: 0,
      reactionInfluence: 'listener reactions are available on the persistent broadcast server',
      swarmAdaptiveFocus: 'initial station calibration',
    },
    djQueue: [],
    recentReactions: [],
    reactionTallies: {},
    swarmArchitecture: {
      totalModels: models.length,
      clusterCounts: {
        Synthesis: 100,
        Harmonic: 100,
        Rhythm: 100,
        Broadcast: 100,
        Mastering: 96,
        Superintendent: 16,
      },
      clusterAverageSynergy: {},
      averageConsensusScore: 0.88,
      cumulativeSelfImprovementGain: 0,
      interactionChains: {},
      recentConsensus: [],
      modelStack: {
        orchestration: 'Aetheris hybrid collective',
        reasoningDepth: 'serverless preview',
        critic: 'Superintendent',
        embeddings: 'available on persistent server',
        voice: 'Web Audio local synthesis',
      },
    },
  };
}

function json(res: any, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export default function handler(req: any, res: any) {
  const requestUrl = new URL(req.url || '/', 'https://aetheris.local');
  const route = requestUrl.pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');

  if (req.method === 'GET' && route === 'state') {
    json(res, 200, snapshot());
    return;
  }

  if (req.method === 'GET' && route === 'health') {
    json(res, 200, {
      ok: true,
      serverTimeMs: Date.now(),
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      totalWsClients: 0,
      quotaCooldownUntil: 0,
      stations: stationHealth,
    });
    return;
  }

  if (req.method === 'GET' && route === 'models') {
    const q = (requestUrl.searchParams.get('q') || '').trim().toLowerCase();
    const cluster = requestUrl.searchParams.get('cluster') || 'all';
    const station = requestUrl.searchParams.get('station') || 'all';
    const page = Math.max(1, Number(requestUrl.searchParams.get('page') || 1));
    const limit = Math.min(100, Math.max(12, Number(requestUrl.searchParams.get('limit') || 48)));
    const filtered = models.filter((model) =>
      (cluster === 'all' || model.cluster === cluster) &&
      (station === 'all' || model.assignedStation === station) &&
      (!q || `${model.id} ${model.codename} ${model.specialty}`.toLowerCase().includes(q))
    );
    const start = (page - 1) * limit;
    json(res, 200, {
      total: filtered.length,
      totalRegistry: models.length,
      page,
      limit,
      items: filtered.slice(start, start + limit),
    });
    return;
  }

  json(res, 501, {
    ok: false,
    error: 'This interactive mutation requires the persistent Aetheris broadcast server.',
  });
}
