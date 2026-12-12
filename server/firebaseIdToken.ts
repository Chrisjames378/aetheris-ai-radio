import { X509Certificate, verify as verifySignature, type KeyObject } from 'node:crypto';

const FIREBASE_CERT_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const MAX_TOKEN_LENGTH = 12_000;
const CLOCK_SKEW_SECONDS = 60;

export interface FirebasePrincipal {
  uid: string;
  email?: string;
  emailVerified: boolean;
  issuedAt: number;
  expiresAt: number;
}

export interface FirebaseTokenVerifierOptions {
  projectId: string;
  nowSeconds?: () => number;
  fetchCertificates?: () => Promise<Record<string, string>>;
  getSigningKey?: (keyId: string) => Promise<KeyObject | null>;
}

export class FirebaseTokenVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FirebaseTokenVerificationError';
  }
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new FirebaseTokenVerificationError('Firebase ID token is malformed.');
  }
}

function defaultCertificateFetcher(): Promise<Record<string, string>> {
  return fetch(FIREBASE_CERT_URL, { signal: AbortSignal.timeout(5000) }).then(async (response) => {
    if (!response.ok) throw new FirebaseTokenVerificationError('Unable to retrieve Firebase signing certificates.');
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new FirebaseTokenVerificationError('Firebase certificate response is invalid.');
    return data as Record<string, string>;
  });
}

export function createFirebaseIdTokenVerifier(options: FirebaseTokenVerifierOptions) {
  const projectId = options.projectId.trim();
  if (!projectId || projectId.length > 128) throw new Error('A valid Firebase project ID is required.');
  let certificateCache: { expiresAt: number; keys: Record<string, string> } | null = null;

  const getSigningKey = options.getSigningKey ?? (async (keyId: string) => {
    const now = Date.now();
    if (!certificateCache || certificateCache.expiresAt <= now) {
      const keys = await (options.fetchCertificates ?? defaultCertificateFetcher)();
      const entries = Object.entries(keys).filter(([kid, pem]) => kid.length > 0 && typeof pem === 'string' && pem.includes('BEGIN CERTIFICATE'));
      if (entries.length === 0) throw new FirebaseTokenVerificationError('No valid Firebase signing certificates were returned.');
      certificateCache = { keys: Object.fromEntries(entries), expiresAt: now + 5 * 60 * 1000 };
    }
    const pem = certificateCache.keys[keyId];
    return pem ? new X509Certificate(pem).publicKey : null;
  });

  return async function verifyFirebaseIdToken(token: string): Promise<FirebasePrincipal> {
    if (typeof token !== 'string' || token.length < 20 || token.length > MAX_TOKEN_LENGTH) {
      throw new FirebaseTokenVerificationError('Firebase ID token is missing or outside the allowed size.');
    }
    const parts = token.split('.');
    if (parts.length !== 3) throw new FirebaseTokenVerificationError('Firebase ID token is malformed.');
    const header = decodeBase64UrlJson(parts[0]);
    const claims = decodeBase64UrlJson(parts[1]);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      throw new FirebaseTokenVerificationError('Firebase ID token uses an unsupported signing algorithm or key.');
    }
    const key = await getSigningKey(header.kid);
    if (!key) throw new FirebaseTokenVerificationError('Firebase ID token signing key is unknown.');
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], 'base64url');
    if (!verifySignature('RSA-SHA256', signed, key, signature)) {
      throw new FirebaseTokenVerificationError('Firebase ID token signature is invalid.');
    }

    const now = options.nowSeconds?.() ?? Math.floor(Date.now() / 1000);
    const uid = claims.sub;
    const issuedAt = claims.iat;
    const expiresAt = claims.exp;
    if (claims.iss !== `https://securetoken.google.com/${projectId}` ||
        claims.aud !== projectId ||
        typeof uid !== 'string' || uid.length < 1 || uid.length > 128 ||
        typeof issuedAt !== 'number' || typeof expiresAt !== 'number' || typeof claims.auth_time !== 'number' ||
        issuedAt > now + CLOCK_SKEW_SECONDS ||
        expiresAt <= now - CLOCK_SKEW_SECONDS ||
        expiresAt <= issuedAt ||
        claims.auth_time > now + CLOCK_SKEW_SECONDS || claims.auth_time > issuedAt + CLOCK_SKEW_SECONDS) {
      throw new FirebaseTokenVerificationError('Firebase ID token claims are invalid, expired or for another project.');
    }
    return {
      uid,
      email: typeof claims.email === 'string' ? claims.email.slice(0, 160) : undefined,
      emailVerified: claims.email_verified === true,
      issuedAt,
      expiresAt,
    };
  };
}
