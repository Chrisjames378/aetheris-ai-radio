import { radioSnapshot } from './radioSnapshot';

export default function handler(_req: any, res: any) {
  const stations = Object.fromEntries(Object.keys(radioSnapshot.stations).map((stationId) => [stationId, {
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
  res.end(JSON.stringify({ ok: true, serverTimeMs: Date.now(), uptimeSec: 0, totalWsClients: 0, quotaCooldownUntil: 0, stations }));
}
