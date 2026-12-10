const stationIds = ['witchhouse', 'wave', 'future_garage', 'progressive_trance'];
const clusters = ['Synthesis', 'Harmonic', 'Rhythm', 'Broadcast', 'Mastering'];
const models = Array.from({ length: 512 }, (_, index) => {
  const i = index + 1;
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

export default function handler(req: any, res: any) {
  const url = new URL(req.url || '/', 'https://aetheris.local');
  const q = (url.searchParams.get('q') || '').trim().toLowerCase();
  const cluster = url.searchParams.get('cluster') || 'all';
  const station = url.searchParams.get('station') || 'all';
  const page = Math.max(1, Number(url.searchParams.get('page') || 1));
  const limit = Math.min(100, Math.max(12, Number(url.searchParams.get('limit') || 48)));
  const filtered = models.filter((model) => (cluster === 'all' || model.cluster === cluster) && (station === 'all' || model.assignedStation === station) && (!q || `${model.id} ${model.codename} ${model.specialty}`.toLowerCase().includes(q)));
  const start = (page - 1) * limit;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ total: filtered.length, totalRegistry: models.length, page, limit, items: filtered.slice(start, start + limit) }));
}
