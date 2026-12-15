import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response, NextFunction } from 'express';
import { createFirebaseAuthMiddleware } from './firebaseAuthMiddleware.ts';
import { FirebaseTokenVerificationError, type FirebasePrincipal } from './firebaseIdToken.ts';

const principal: FirebasePrincipal = {
  uid: 'firebase-user-123',
  email: 'listener@example.test',
  emailVerified: true,
  issuedAt: 1_800_000_000,
  expiresAt: 1_800_003_600,
};

function harness(authorization?: string, verifier: (token: string) => Promise<FirebasePrincipal> = async () => principal) {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let body: unknown;
  let nextCalls = 0;
  const locals: Record<string, unknown> = {};
  const req = { get: (name: string) => name.toLowerCase() === 'authorization' ? authorization : undefined } as unknown as Request;
  const res = {
    locals,
    setHeader: (name: string, value: string) => headers.set(name.toLowerCase(), value),
    status: (code: number) => { statusCode = code; return res; },
    json: (value: unknown) => { body = value; return res; },
  } as unknown as Response;
  const next: NextFunction = () => { nextCalls += 1; };
  return {
    run: () => createFirebaseAuthMiddleware(verifier)(req, res, next),
    headers, locals, get statusCode() { return statusCode; },
    get body() { return body; }, get nextCalls() { return nextCalls; },
  };
}

test('accepts a valid bearer token and exposes only the verified principal', async () => {
  let receivedToken = '';
  const h = harness('Bearer signed.firebase.token', async (token) => {
    receivedToken = token;
    return principal;
  });
  await h.run();
  assert.equal(receivedToken, 'signed.firebase.token');
  assert.equal(h.nextCalls, 1);
  assert.deepEqual(h.locals.firebasePrincipal, principal);
  assert.equal(h.statusCode, 200);
});

test('rejects missing, malformed and non-bearer authorization headers', async () => {
  for (const header of [undefined, '', 'Basic abc', 'Bearer', 'Bearer token extra']) {
    const h = harness(header);
    await h.run();
    assert.equal(h.statusCode, 401);
    assert.equal(h.nextCalls, 0);
    assert.equal(h.headers.get('www-authenticate'), 'Bearer');
    assert.equal(h.locals.firebasePrincipal, undefined);
  }
});

test('fails closed when Firebase token verification rejects a token', async () => {
  const h = harness('Bearer invalid.token.value', async () => {
    throw new FirebaseTokenVerificationError('signature mismatch');
  });
  await h.run();
  assert.equal(h.statusCode, 401);
  assert.equal(h.nextCalls, 0);
  assert.deepEqual(h.body, { error: 'Firebase authentication failed.', code: 'invalid_token' });
  assert.equal(h.locals.firebasePrincipal, undefined);
});

test('does not expose unexpected verifier errors', async () => {
  const h = harness('Bearer token.value.here', async () => {
    throw new Error('private certificate fetch detail');
  });
  await h.run();
  assert.equal(h.statusCode, 401);
  assert.equal(JSON.stringify(h.body).includes('private certificate'), false);
  assert.equal(h.nextCalls, 0);
});
