import express, { type Request, type Response } from 'express';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { parseCookie, stringifySetCookie } from 'cookie';
import { SignJWT, jwtVerify } from 'jose';
import nodemailer from 'nodemailer';
import { ensureSchema, execute, query } from './server/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isProduction = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;
const SESSION_COOKIE = 'webdev_app_session';
const OAUTH_STATE_COOKIE = '__Host-oauth_state';
const app = express();
export { app };
const contactAttempts = new Map<string, { count: number; resetAt: number }>();
const CONTACT_RATE_WINDOW_MS = 15 * 60 * 1000;
const CONTACT_RATE_LIMIT = 5;

app.use(express.json({ limit: '200kb' }));
app.use(express.urlencoded({ extended: true, limit: '200kb' }));

function jsonError(res: Response, status: number, error: string, code?: string) {
  res.status(status).json({ error, ...(code ? { code } : {}) });
}

function getOrigin(req: Request) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const protocol = forwardedProto || (req.protocol === 'http' ? 'http' : 'https');
  const host = forwardedHost || req.headers.host;
  if (!host) return null;
  const candidate = `${protocol}://${host}`;
  try {
    const url = new URL(candidate);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('invalid protocol');
    return url.origin;
  } catch {
    return null;
  }
}

function getTrustedOAuthOrigin(req: Request) {
  const origin = getOrigin(req);
  if (!origin) return null;
  const configuredOrigins = (process.env.APP_ORIGINS || process.env.APP_ORIGIN || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
  return configuredOrigins.length === 0 || configuredOrigins.includes(origin) ? origin : null;
}

async function encodeOAuthState(value: { redirectUri: string; nonce: string }) {
  return new SignJWT(value)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(getSessionSecret());
}

async function decodeOAuthState(value: string) {
  try {
    const { payload } = await jwtVerify(value, getSessionSecret(), { algorithms: ['HS256'] });
    const redirectUri = typeof payload.redirectUri === 'string' ? payload.redirectUri : '';
    const nonce = typeof payload.nonce === 'string' ? payload.nonce : '';
    return redirectUri && nonce ? { redirectUri, nonce } : null;
  } catch {
    return null;
  }
}

function getSessionSecret() {
  const secret = process.env.MANUS_JWT_SECRET;
  if (!secret) throw new Error('MANUS_JWT_SECRET is unavailable');
  return new TextEncoder().encode(secret);
}

async function createSessionToken(openId: string, name: string) {
  return new SignJWT({ openId, appId: process.env.MANUS_PROJECT_ID || '', name })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuedAt()
    .setExpirationTime('365d')
    .sign(getSessionSecret());
}

async function verifySession(token: string | undefined) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getSessionSecret(), { algorithms: ['HS256'] });
    const openId = typeof payload.openId === 'string' ? payload.openId : '';
    const appId = typeof payload.appId === 'string' ? payload.appId : '';
    const name = typeof payload.name === 'string' ? payload.name : '';
    if (!openId || appId !== (process.env.MANUS_PROJECT_ID || '')) return null;
    return { openId, name };
  } catch {
    return null;
  }
}

async function getAuthenticatedUser(req: Request) {
  const cookies = parseCookie(req.headers.cookie || '');
  const identity = await verifySession(cookies[SESSION_COOKIE]);
  if (!identity) return null;
  const rows = await query('SELECT id, openId, name, email, loginMethod, role, createdAt, updatedAt, lastSignedIn FROM users WHERE openId = ? LIMIT 1', [identity.openId]);
  return rows[0] || null;
}

async function requireUser(req: Request, res: Response) {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      jsonError(res, 401, 'Please sign in to continue', 'auth_required');
      return null;
    }
    return user;
  } catch (error) {
    console.error('[Auth] request authentication failed', error);
    jsonError(res, 500, 'Authentication service unavailable', 'auth_unavailable');
    return null;
  }
}

async function oauthPost(pathname: string, body: Record<string, string>) {
  const base = process.env.MANUS_OAUTH_API_URL;
  if (!base) throw new Error('MANUS_OAUTH_API_URL is unavailable');
  const response = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new Error(`${pathname} failed (${response.status})`);
  return data;
}

app.get('/api/auth/login', async (req, res) => {
  const origin = getTrustedOAuthOrigin(req);
  if (!origin || !process.env.MANUS_PROJECT_ID || !process.env.MANUS_OAUTH_PORTAL_URL) {
    jsonError(res, 500, 'Manus OAuth is not configured', 'oauth_unavailable');
    return;
  }
  const nonce = randomBytes(24).toString('hex');
  const redirectUri = `${origin}/api/oauth/callback`;
  try {
    const state = await encodeOAuthState({ redirectUri, nonce });
    res.setHeader('Set-Cookie', stringifySetCookie({ name: OAUTH_STATE_COOKIE, value: nonce, httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: 600 }));
    const authUrl = new URL('/app-auth', process.env.MANUS_OAUTH_PORTAL_URL);
    authUrl.searchParams.set('appId', process.env.MANUS_PROJECT_ID);
    authUrl.searchParams.set('redirectUri', redirectUri);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('responseType', 'code');
    res.redirect(authUrl.toString());
  } catch (error) {
    console.error('[OAuth] login setup failed', error);
    jsonError(res, 500, 'Manus OAuth is not configured', 'oauth_unavailable');
  }
});

app.get('/api/oauth/callback', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const expectedNonce = parseCookie(req.headers.cookie || '')[OAUTH_STATE_COOKIE];
  const callbackOrigin = getTrustedOAuthOrigin(req);
  const decoded = state ? await decodeOAuthState(state) : null;
  const expectedRedirectUri = callbackOrigin ? `${callbackOrigin}/api/oauth/callback` : '';
  res.setHeader('Set-Cookie', stringifySetCookie({ name: OAUTH_STATE_COOKIE, value: '', httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: 0 }));
  if (!code || !state || !decoded || !decoded.nonce || decoded.nonce !== expectedNonce || decoded.redirectUri !== expectedRedirectUri) {
    jsonError(res, 403, 'Invalid OAuth state');
    return;
  }
  try {
    const token = await oauthPost('/webdev.v1.WebDevAuthPublicService/ExchangeToken', {
      clientId: process.env.MANUS_PROJECT_ID || '',
      grantType: 'authorization_code',
      code,
      redirectUri: decoded.redirectUri,
    });
    const userInfo = await oauthPost('/webdev.v1.WebDevAuthPublicService/GetUserInfo', { accessToken: String(token.accessToken || '') });
    const openId = String(userInfo.openId || '');
    if (!openId) throw new Error('OAuth user info did not include openId');
    const name = String(userInfo.name || 'Aetheris Listener');
    const email = userInfo.email ? String(userInfo.email) : null;
    const loginMethod = userInfo.platform ? String(userInfo.platform) : null;
    await execute(`INSERT INTO users (openId, name, email, loginMethod, lastSignedIn) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) ON DUPLICATE KEY UPDATE name = VALUES(name), email = VALUES(email), loginMethod = VALUES(loginMethod), lastSignedIn = CURRENT_TIMESTAMP`, [openId, name, email, loginMethod]);
    const session = await createSessionToken(openId, name);
    res.setHeader('Set-Cookie', stringifySetCookie({ name: SESSION_COOKIE, value: session, httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: ONE_YEAR_SECONDS }));
    res.redirect(`${callbackOrigin}/`);
  } catch (error) {
    console.error('[OAuth] callback failed', error);
    jsonError(res, 500, 'OAuth callback failed');
  }
});

app.get('/api/auth/me', async (req, res) => {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    res.json({ user: null });
    return;
  }
  res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.post('/api/auth/logout', (_req, res) => {
  res.setHeader('Set-Cookie', stringifySetCookie({ name: SESSION_COOKIE, value: '', httpOnly: true, secure: true, sameSite: 'none', path: '/', maxAge: 0 }));
  res.json({ ok: true });
});

function stationValue(body: Record<string, unknown>, key: string, fallback = '') {
  const value = body[key];
  return typeof value === 'string' ? value.slice(0, 320) : fallback;
}

function contactClientKey(req: Request) {
  const forwardedFor = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwardedFor || String(req.headers['x-real-ip'] || '').trim() || req.socket.remoteAddress || 'unknown';
}

function consumeContactAttempt(req: Request) {
  const now = Date.now();
  const key = contactClientKey(req);
  const current = contactAttempts.get(key);
  if (!current || current.resetAt <= now) {
    contactAttempts.set(key, { count: 1, resetAt: now + CONTACT_RATE_WINDOW_MS });
    return { allowed: true, retryAfter: 0 };
  }
  if (current.count >= CONTACT_RATE_LIMIT) {
    return { allowed: false, retryAfter: Math.ceil((current.resetAt - now) / 1000) };
  }
  current.count += 1;
  return { allowed: true, retryAfter: 0 };
}

function getEmailStatus() {
  const resendConfigured = Boolean(process.env.RESEND_API_KEY);
  const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  return {
    emailConfigured: resendConfigured || smtpConfigured,
    emailSenderConfigured: Boolean((resendConfigured && process.env.EMAIL_FROM) || smtpConfigured),
  };
}

app.get('/api/stations/saved', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  const rows = await query('SELECT stationId AS id, name, genre, frequency, color, listeners, mood, track, artist, bpm, `key`, signal, prompt FROM saved_stations WHERE ownerId = ? ORDER BY updatedAt DESC', [user.id]);
  res.json({ stations: rows });
});

app.post('/api/stations/saved', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  const body = req.body as Record<string, unknown>;
  const stationId = stationValue(body, 'id');
  const name = stationValue(body, 'name');
  if (!stationId || !name) {
    jsonError(res, 400, 'Station id and name are required');
    return;
  }
  await execute(`INSERT INTO saved_stations (ownerId, stationId, name, genre, frequency, color, listeners, mood, track, artist, bpm, \`key\`, signal, prompt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), genre = VALUES(genre), frequency = VALUES(frequency), color = VALUES(color), listeners = VALUES(listeners), mood = VALUES(mood), track = VALUES(track), artist = VALUES(artist), bpm = VALUES(bpm), \`key\` = VALUES(\`key\`), signal = VALUES(signal), prompt = VALUES(prompt)`, [user.id, stationId, name, stationValue(body, 'genre'), stationValue(body, 'frequency'), stationValue(body, 'color'), stationValue(body, 'listeners', '1'), stationValue(body, 'mood'), stationValue(body, 'track'), stationValue(body, 'artist'), stationValue(body, 'bpm'), stationValue(body, 'key'), Number(body.signal) || 97, stationValue(body, 'prompt')]);
  res.status(201).json({ ok: true });
});

app.delete('/api/stations/saved/:stationId', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  await execute('DELETE FROM saved_stations WHERE ownerId = ? AND stationId = ?', [user.id, req.params.stationId]);
  res.json({ ok: true });
});

app.post('/api/contact', async (req, res) => {
  const quota = consumeContactAttempt(req);
  if (!quota.allowed) {
    res.setHeader('Retry-After', String(quota.retryAfter));
    jsonError(res, 429, 'Too many contact attempts. Please try again later.', 'contact_rate_limited');
    return;
  }
  const body = req.body as Record<string, unknown>;
  if (stationValue(body, 'website')) {
    res.status(202).json({ ok: true });
    return;
  }
  const name = stationValue(body, 'name', 'Aetheris listener');
  const email = stationValue(body, 'email');
  const subject = stationValue(body, 'subject', 'New Aetheris Radio contact');
  const message = stationValue(body, 'message');
  if (!email || !message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    jsonError(res, 400, 'A valid email and message are required');
    return;
  }
  const to = process.env.CONTACT_TO || 'aetheris.radio@gmail.com';
  try {
    if (process.env.RESEND_API_KEY && process.env.EMAIL_FROM) {
      const response = await fetch('https://api.resend.com/emails', { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], reply_to: email, subject, text: `From: ${name} <${email}>\n\n${message}` }) });
      if (!response.ok) {
        const providerError = (await response.text()).slice(0, 240);
        throw new Error(`Resend delivery failed (${response.status}): ${providerError}`);
      }
    } else if (process.env.RESEND_API_KEY) {
      jsonError(res, 503, 'Resend is configured, but EMAIL_FROM must be a verified sender address.', 'email_sender_not_configured');
      return;
    } else if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      const transporter = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: process.env.SMTP_SECURE === 'true', auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
      await transporter.sendMail({ from: process.env.EMAIL_FROM || process.env.SMTP_USER, to, replyTo: email, subject, text: `From: ${name} <${email}>\n\n${message}` });
    } else {
      jsonError(res, 503, 'Email delivery is not configured yet. Add RESEND_API_KEY or SMTP credentials in project secrets.', 'email_not_configured');
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('[Contact] delivery failed', error);
    jsonError(res, 502, 'Email delivery failed. Please try again later.', 'email_delivery_failed');
  }
});

app.get('/api/health', async (_req, res) => {
  try {
    await query('SELECT 1');
    res.json({ ok: true, database: true, ...getEmailStatus() });
  } catch (error) {
    console.error('[Health] database check failed', error);
    res.status(503).json({ ok: false, database: false, ...getEmailStatus() });
  }
});

async function configureFrontend() {
  if (isProduction) {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
      res.sendFile(path.resolve(__dirname, 'dist/index.html'));
    });
    return;
  }
  const vite: ViteDevServer = await createViteServer({
    plugins: [{
      name: 'aetheris-preview-no-hmr-client',
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          return html.replace(/<script[^>]*src=["']\/@vite\/client["'][^>]*><\/script>\s*/g, '');
        },
      },
    }],
    server: { middlewareMode: true, hmr: false },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

async function start() {
  await ensureSchema();
  await configureFrontend();
  app.listen(PORT, '0.0.0.0', () => console.log(`[Aetheris] server listening on ${PORT}`));
}

if (process.env.VERCEL !== '1') {
  start().catch(error => { console.error('[Aetheris] startup failed', error); process.exit(1); });
}
