export default function handler(_req: any, res: any) {
  res.statusCode = 501;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({
    ok: false,
    error: 'This interactive mutation requires the persistent Aetheris broadcast server.',
  }));
}
