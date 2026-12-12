export default function handler(_req: any, res: any) {
  const stationIds = ['witchhouse', 'wave', 'future_garage', 'progressive_trance'];
  const stations = Object.fromEntries(stationIds.map((stationId) => [stationId, {
    stationId, connectedClients: 0, cycleSuccessCount: 0, cycleFailureCount: 0,
    lastCycleDurationMs: null, lastSuccessAt: null, lastErrorMessage: null, isSynthesizing: false,
  }]));
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({
    ok: true,
    deploymentMode: 'vercel-serverless-preview',
    persistentAudio: false,
    websocketBroadcast: false,
    aiProviderRouting: 'requires-persistent-backend',
    serverTimeMs: Date.now(),
    uptimeSec: 0,
    totalWsClients: 0,
    quotaCooldownUntil: 0,
    stations,
  }));
}
