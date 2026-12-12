import type { RequestHandler } from 'express';
import {
  FirebaseTokenVerificationError,
  type FirebasePrincipal,
} from './firebaseIdToken.ts';

export interface FirebaseAuthenticatedLocals {
  firebasePrincipal?: FirebasePrincipal;
}

export type FirebaseTokenVerifier = (token: string) => Promise<FirebasePrincipal>;

/**
 * Fail-closed bearer authentication middleware.
 * The verified principal is placed in res.locals; request JSON is never trusted
 * to supply an actor/owner identity.
 */
export function createFirebaseAuthMiddleware(
  verifyToken: FirebaseTokenVerifier,
): RequestHandler {
  return async (req, res, next) => {
    const authorization = req.get('authorization');
    const match = authorization?.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'A valid Firebase bearer token is required.', code: 'authentication_required' });
      return;
    }

    try {
      const principal = await verifyToken(match[1]);
      res.locals.firebasePrincipal = principal;
      next();
    } catch (error) {
      if (!(error instanceof FirebaseTokenVerificationError)) {
        // Do not leak verifier internals or token material to callers.
      }
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      res.status(401).json({ error: 'Firebase authentication failed.', code: 'invalid_token' });
    }
  };
}
