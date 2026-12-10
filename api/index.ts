import { app } from '../server';
import { ensureSchema } from '../server/db';

let schemaReady: Promise<void> | null = null;

function prepare() {
  if (!schemaReady) schemaReady = ensureSchema();
  return schemaReady;
}

export default async function handler(req: any, res: any) {
  try {
    await prepare();
    return app(req, res);
  } catch (error) {
    console.error('[Aetheris] Vercel function initialization failed', error);
    if (!res.headersSent) {
      res.status(503).json({ ok: false, error: 'Service unavailable' });
    }
  }
}
