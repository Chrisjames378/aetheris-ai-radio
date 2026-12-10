import type { Request, Response } from 'express';
import { createApp } from '../server';

let appPromise: ReturnType<typeof createApp> | null = null;

export default async function handler(req: Request, res: Response) {
  try {
    appPromise ??= createApp({ withWebSocket: false });
    const app = await appPromise;
    return app(req, res);
  } catch (error) {
    console.error('[Aetheris] Vercel API initialization failed', error);
    if (!res.headersSent) {
      res.status(503).json({ ok: false, error: 'Service unavailable' });
    }
  }
}
