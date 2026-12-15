import express, { Router } from 'express';
import type { Request } from 'express';
import { BroadcastIngestError, ingestBroadcastMaster, type BroadcastIngestDependencies } from './broadcastLibraryIngest.ts';
import { createFirebaseAuthMiddleware, type FirebaseTokenVerifier } from './firebaseAuthMiddleware.ts';
import { createIpRateLimiter } from './rateLimit.ts';

export interface BroadcastUploadRouteOptions {
  verifyToken: FirebaseTokenVerifier;
  dependencies: BroadcastIngestDependencies;
}

function header(req: Request, name: string): string {
  return String(req.get(name) ?? '').trim();
}

/**
 * Authenticated raw-audio upload route. The verified Firebase UID is the only
 * source of actor/rights-confirmation identity; no owner ID is accepted from
 * request data. The router is deliberately dependency-injected so a caller
 * must provide a real station ACL, durable storage and durable queue.
 */
export function createBroadcastUploadRouter(options: BroadcastUploadRouteOptions) {
  const router = Router();
  const authenticate = createFirebaseAuthMiddleware(options.verifyToken);
  const uploadLimiter = createIpRateLimiter(8, 60_000, 'Broadcast upload limit reached. Please wait before retrying.');

  router.post(
    '/:stationId/:trackId',
    uploadLimiter,
    authenticate,
    express.raw({ type: ['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/ogg', 'application/ogg'], limit: '25mb' }),
    async (req, res) => {
      const principal = res.locals.firebasePrincipal;
      if (!principal) {
        res.status(401).json({ error: 'Authentication is required.', code: 'authentication_required' });
        return;
      }
      if (!Buffer.isBuffer(req.body)) {
        res.status(415).json({ error: 'Send the audio bytes directly with a supported audio Content-Type.', code: 'unsupported_media_type' });
        return;
      }
      if (header(req, 'x-rights-confirmed').toLowerCase() !== 'true') {
        res.status(400).json({ error: 'Explicit rights confirmation is required.', code: 'rights_confirmation_required' });
        return;
      }
      const durationSeconds = Number(header(req, 'x-duration-seconds'));
      try {
        const asset = await ingestBroadcastMaster({
          actorId: principal.uid,
          stationId: req.params.stationId,
          trackId: req.params.trackId,
          title: header(req, 'x-track-title'),
          genre: header(req, 'x-track-genre'),
          status: header(req, 'x-rights-status') as 'approved' | 'on_air',
          usagePermission: header(req, 'x-usage-permission') as 'broadcast' | 'commercial',
          rightsConfirmedBy: principal.uid,
          durationSeconds,
          mimeType: req.get('content-type') ?? '',
          bytes: new Uint8Array(req.body),
        }, options.dependencies);
        res.setHeader('Cache-Control', 'no-store');
        res.status(201).json({
          ok: true,
          asset: {
            assetId: asset.assetId,
            stationId: asset.stationId,
            trackId: asset.trackId,
            title: asset.title,
            format: asset.format,
            byteLength: asset.byteLength,
            durationSeconds: asset.durationSeconds,
            sha256: asset.sha256,
            idempotencyKey: asset.idempotencyKey,
            rights: asset.rights,
          },
        });
      } catch (error) {
        if (error instanceof BroadcastIngestError) {
          const status = error.code === 'UNAUTHORIZED' ? 403 :
            error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED_AUDIO' ? 400 :
            error.code === 'STORAGE_FAILED' || error.code === 'QUEUE_FAILED' || error.code === 'AUTHORIZATION_UNAVAILABLE' ? 503 : 500;
          res.status(status).json({ error: error.message, code: error.code });
          return;
        }
        res.status(500).json({ error: 'Broadcast upload failed.', code: 'broadcast_upload_failed' });
      }
    }
  );

  return router;
}
