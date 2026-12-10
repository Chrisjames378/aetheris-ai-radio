import { radioSnapshot } from './radioSnapshot';

const stations = radioSnapshot.stations;
const models = Array.from({ length: 512 }, (_, index) => {
  const i = index + 1;
  const stationIds = ['witchhouse', 'wave', 'future_garage', 'progressive_trance'];
  const clusters = ['Synthesis', 'Harmonic', 'Rhythm', 'Broadcast', 'Mastering'];
  const assignedStation = stationIds[index % stationIds.length];
  const cluster = i <= 16 ? 'Superintendent' : clusters[index % clusters.length];
  return {
    id: `H-${String(i).padStart(3, '0')}`,
    codename: `Aetheris-${cluster}-${String(i).padStart(3, '0')}`,
    cluster,
    assignedStation,
    specialty: `${cluster} calibration for ${assignedStation.replace('_', ' ')}`,
    synergyWeight: Number((1 + ((i * 13) % 45) / 100).toFixed(2)),
    cyclesCompleted: 4 + ((i * 5) % 19),
    lastContribution: `Calibrated ${assignedStation.replace('_', ' ')} ${cluster.toLowerCase()} weights`,
  };
});

export default function handler(_req: any, res: any) {
  const stationHealth = Object.fromEntries(Object.keys(stations).map((stationId) => [stationId, {
    stationId,
    connectedClients: 0,
    cycleSuccessCount: 0,
    cycleFailureCount: 0,
    lastCycleDurationMs: null,
    lastSuccessAt: null,
    lastErrorMessage: null,
    isSynthesizing: false,
  }]));
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({
    totalModels: models.length,
    superintendentName: 'Aetheris Superintendent',
    convergenceMode: 'serverless-preview',
    totalCyclesCompleted: 4,
    activeTaskForceIds: [],
    stations,
    evolutionLog: [],
    schedule: [],
    stationMemory: radioSnapshot.stationMemory,
    regionalMood: radioSnapshot.regionalMood,
    worldListeners: 0,
    serverEpochMs: Date.now(),
    autoDj: { enabled: false, intervalBars: 8, mode: 'mood_morph', lastTransitionAt: null },
    djQueue: [],
    recentReactions: [],
    reactionTallies: {},
    swarmArchitecture: { totalModels: models.length, clusterCounts: {}, clusterAverageSynergy: {}, averageConsensusScore: 0.88, cumulativeSelfImprovementGain: 0, interactionChains: {}, recentConsensus: [] },
    stationHealth,
  }));
}
