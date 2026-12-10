const configuredApiBase = import.meta.env.VITE_RADIO_API_BASE_URL?.trim();
const configuredStreamBase = import.meta.env.VITE_RADIO_STREAM_BASE_URL?.trim();

/**
 * Resolves all stateful HTTP APIs against the persistent radio service.
 * This is required because Vercel hosts the static frontend, while the
 * Express/WebSocket broadcast engine runs on Fly.io.
 */
export function apiUrl(path: string): string {
  const base =
    configuredApiBase ||
    configuredStreamBase ||
    (typeof window !== 'undefined' ? window.location.origin : '');
  if (!base) return path;
  return new URL(path.replace(/^\/+/, ''), `${base.replace(/\/+$/, '')}/`).toString();
}

export function radioWebSocketUrl(path = '/ws'): string {
  const httpUrl = new URL(apiUrl(path));
  httpUrl.protocol = httpUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  return httpUrl.toString();
}
