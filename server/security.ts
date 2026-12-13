import dns from 'node:dns/promises';
import net from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { Request, Response, NextFunction } from 'express';
import { hashToken } from './crypto.ts';
import { getSessionAuth, type DbUser } from './db.ts';

export interface AuthedRequest extends Request {
  user?: DbUser;
  sessionToken?: string;
  sessionId?: string;
}

function isPrivateIp(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(normalized)) {
    const low = normalized.toLowerCase();
    if (low === '::1' || low === '::' || low.startsWith('fe80:') || low.startsWith('fc') || low.startsWith('fd')) {
      return true;
    }
  }
  return false;
}

export async function validateProviderUrl(rawUrl: string, allowLocal = false): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid provider base URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Provider URL must use http or https.');
  }

  if (parsed.protocol === 'http:' && !allowLocal) {
    throw new Error('HTTPS is required unless "Allow local HTTP" is enabled.');
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) throw new Error('Provider URL must include a hostname.');

  if (!allowLocal) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      throw new Error('Local/private hostnames are blocked unless "Allow local HTTP" is enabled.');
    }
    if (net.isIP(host) && isPrivateIp(host)) {
      throw new Error('Private IP addresses are blocked unless "Allow local HTTP" is enabled.');
    }
    try {
      const records = await dns.lookup(host, { all: true });
      if (records.some((r) => isPrivateIp(r.address))) {
        throw new Error('Provider hostname resolves to a private network address.');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('private')) throw err;
    }
  }

  return parsed.toString().replace(/\/+$/, '');
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function extractTokenFromRequest(req: IncomingMessage): string {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const cookies = parseCookies(typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined);
  return cookies.beru_session || '';
}

export function parseDeviceLabel(userAgentHeader: string | undefined): string {
  const ua = String(userAgentHeader || '');
  if (!ua) return 'API Client';

  let os = 'Desktop';
  if (/android/i.test(ua)) os = 'Android';
  else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
  else if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
  else if (/windows/i.test(ua)) os = 'Windows';
  else if (/linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/edg\//i.test(ua)) browser = 'Edge';
  else if (/firefox\//i.test(ua)) browser = 'Firefox';
  else if (/chrome\//i.test(ua) && !/edg\//i.test(ua)) browser = 'Chrome';
  else if (/safari\//i.test(ua) && !/chrome\//i.test(ua)) browser = 'Safari';
  else if (/node|undici|curl/i.test(ua)) browser = 'CLI / SDK';

  return `${browser} · ${os}`;
}

export function getClientIp(req: Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  return fwd || req.ip || req.socket?.remoteAddress || '';
}

function isSecureRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return (
    req.secure ||
    proto.includes('https') ||
    process.env.NODE_ENV === 'production' ||
    Boolean(process.env.APP_URL?.startsWith('https://'))
  );
}

export function setSessionCookie(req: Request, res: Response, token: string, maxAgeSeconds = 60 * 60 * 24 * 30): void {
  const isHttps = isSecureRequest(req);
  const parts = [
    `beru_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = isSecureRequest(req);
  const parts = [
    'beru_session=',
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function collectCandidateHosts(headers: IncomingMessage['headers']): { fullHosts: Set<string>; hostnames: Set<string> } {
  const fullHosts = new Set<string>();
  const hostnames = new Set<string>();

  const rawValues = [
    headers['x-forwarded-host'],
    headers['x-original-host'],
    headers.host,
  ];

  for (const raw of rawValues) {
    if (!raw) continue;
    const str = Array.isArray(raw) ? raw.join(',') : String(raw);
    for (const part of str.split(',')) {
      const cleaned = part.trim().toLowerCase();
      if (!cleaned) continue;
      fullHosts.add(cleaned);
      const hostname = cleaned.split(':')[0];
      if (hostname) {
        hostnames.add(hostname);
      }
    }
  }

  for (const envUrl of [process.env.APP_URL, process.env.SHARED_APP_URL]) {
    if (!envUrl) continue;
    try {
      const appUrl = new URL(envUrl);
      const hostLower = appUrl.host.toLowerCase();
      const hostnameLower = appUrl.hostname.toLowerCase();
      fullHosts.add(hostLower);
      hostnames.add(hostnameLower);
      if (hostnameLower.startsWith('ais-dev-')) {
        const sibling = `ais-pre-${hostnameLower.slice('ais-dev-'.length)}`;
        fullHosts.add(sibling);
        hostnames.add(sibling);
      } else if (hostnameLower.startsWith('ais-pre-')) {
        const sibling = `ais-dev-${hostnameLower.slice('ais-pre-'.length)}`;
        fullHosts.add(sibling);
        hostnames.add(sibling);
      }
    } catch {
      // ignore invalid URL
    }
  }

  return { fullHosts, hostnames };
}

export function isAllowedWebSocketOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }

  const originProto = originUrl.protocol.toLowerCase();
  const originHost = originUrl.host.toLowerCase();
  const originHostname = originUrl.hostname.toLowerCase();

  // Allow Capacitor / Ionic Android WebView and local dev origins
  if (
    originProto === 'capacitor:' ||
    originProto === 'ionic:' ||
    originHostname === 'localhost' ||
    originHostname === '127.0.0.1'
  ) {
    return true;
  }

  const { fullHosts, hostnames } = collectCandidateHosts(req.headers);
  if (fullHosts.size === 0) return true;
  return fullHosts.has(originHost) || hostnames.has(originHostname);
}

export function verifySameOriginForCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (req.headers.authorization?.startsWith('Bearer ')) return true;

  const { fullHosts, hostnames } = collectCandidateHosts(req.headers);
  const origin = req.headers.origin;
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const originHost = originUrl.host.toLowerCase();
      const originHostname = originUrl.hostname.toLowerCase();
      return fullHosts.has(originHost) || hostnames.has(originHostname);
    } catch {
      return false;
    }
  }

  const referer = req.headers.referer;
  if (referer) {
    try {
      const refUrl = new URL(referer);
      const refHost = refUrl.host.toLowerCase();
      const refHostname = refUrl.hostname.toLowerCase();
      return fullHosts.has(refHost) || hostnames.has(refHostname);
    } catch {
      return false;
    }
  }

  return Boolean(req.headers['x-requested-with']);
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!verifySameOriginForCookieMutation(req)) {
    res.status(403).json({ error: 'Cross-origin request rejected.' });
    return;
  }
  const token = extractTokenFromRequest(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const auth = getSessionAuth(hashToken(token));
  if (!auth) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  req.user = auth.user;
  req.sessionToken = token;
  req.sessionId = auth.sessionId;
  next();
}
