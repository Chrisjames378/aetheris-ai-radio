import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  createFirebaseIdTokenVerifier,
  FirebaseTokenVerificationError,
} from './firebaseIdToken.ts';

const PROJECT_ID = 'rising-environs-501816-g8';
const NOW = 1_800_000_000;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function token(overrides: Record<string, unknown> = {}, headerOverrides: Record<string, unknown> = {}): string {
  const header = encode({ alg: 'RS256', typ: 'JWT', kid: 'test-key', ...headerOverrides });
  const claims = encode({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: 'firebase-user-123',
    iat: NOW - 10,
    auth_time: NOW - 20,
    exp: NOW + 3600,
    email: 'listener@example.com',
    email_verified: true,
    ...overrides,
  });
  const input = `${header}.${claims}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}

function verifier() {
  return createFirebaseIdTokenVerifier({
    projectId: PROJECT_ID,
    nowSeconds: () => NOW,
    getSigningKey: async (kid) => kid === 'test-key' ? publicKey : null,
  });
}

test('verifies Firebase ID token signature and project claims', async () => {
  const principal = await verifier()(token());
  assert.equal(principal.uid, 'firebase-user-123');
  assert.equal(principal.email, 'listener@example.com');
  assert.equal(principal.emailVerified, true);
  assert.equal(principal.expiresAt, NOW + 3600);
});

test('rejects a tampered token signature', async () => {
  const valid = token().split('.');
  valid[1] = encode({ sub: 'attacker', aud: PROJECT_ID });
  await assert.rejects(() => verifier()(valid.join('.')), FirebaseTokenVerificationError);
});

test('rejects tokens for a different Firebase project', async () => {
  await assert.rejects(() => verifier()(token({ aud: 'another-project' })), /claims are invalid/);
  await assert.rejects(() => verifier()(token({ iss: 'https://securetoken.google.com/another-project' })), /claims are invalid/);
});

test('rejects expired, future-issued and invalid-lifetime tokens', async () => {
  await assert.rejects(() => verifier()(token({ exp: NOW - 120 })), /claims are invalid/);
  await assert.rejects(() => verifier()(token({ iat: NOW + 120 })), /claims are invalid/);
  await assert.rejects(() => verifier()(token({ exp: NOW + 5, iat: NOW + 10 })), /claims are invalid/);
});

test('rejects unsupported algorithms and unknown key IDs', async () => {
  await assert.rejects(() => verifier()(token({}, { alg: 'none' })), /unsupported signing algorithm/);
  const unknown = createFirebaseIdTokenVerifier({
    projectId: PROJECT_ID,
    nowSeconds: () => NOW,
    getSigningKey: async () => null,
  });
  await assert.rejects(() => unknown(token()), /signing key is unknown/);
});

test('rejects malformed and oversized tokens', async () => {
  await assert.rejects(() => verifier()('not.a.valid.token.extra-padding'), /malformed/);
  await assert.rejects(() => verifier()('x'.repeat(12_001)), /allowed size/);
});

test('rejects an empty Firebase project ID at construction', () => {
  assert.throws(() => createFirebaseIdTokenVerifier({ projectId: ' ' }), /project ID is required/);
});
