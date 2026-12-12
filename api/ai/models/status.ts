export default function handler(_req: any, res: any) {
  res.statusCode = 501;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({
    ok: false,
    code: 'PERSISTENT_BACKEND_REQUIRED',
    error: 'This endpoint is served by the persistent Aetheris radio backend, not Vercel serverless.',
    action: 'Set VITE_RADIO_API_BASE_URL and VITE_RADIO_STREAM_BASE_URL to the deployed Fly HTTPS origin, then redeploy the Vercel frontend.',
  }));
}
