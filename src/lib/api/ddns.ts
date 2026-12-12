import { getDeps } from '@/lib/deps';
import { ddnsUpdate, type DdnsAnswer } from '@/lib/pods/ddns';
import { hit, ipKey } from '@/lib/security/rate-limit';
import { clientIp, errorFacts } from './http';

const IP_WINDOWS = [
  { seconds: 60, max: 30 },
  { seconds: 3600, max: 300 },
];

const ZONE = 'podu.dev';
const HOSTNAME_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.podu\.dev$/;

export function plain(a: DdnsAnswer, status = 200, extra: Record<string, string> = {}): Response {
  const body = [a.code, a.ip, a.detail].filter(Boolean).join(' ');
  const headers: Record<string, string> = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra };
  if (a.retryAfter !== undefined) headers['Retry-After'] = String(Math.max(1, Math.ceil(a.retryAfter)));
  return new Response(body, { status, headers });
}

async function guardedPlain(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    console.error('DDNS error', e instanceof Error ? e.name : 'unknown error', errorFacts(e));
    return plain({ code: '911' });
  }
}

async function ipLimited(req: Request): Promise<Response | null> {
  const deps = getDeps();
  const now = (deps.now ?? (() => new Date()))();
  const r = await hit(deps.db, 'ddns-ip', ipKey(clientIp(req)), IP_WINDOWS, now);
  return r.ok ? null : plain({ code: 'abuse', detail: 'Too many requests.', retryAfter: r.retryAfter });
}

export function bearerToken(header: string | null): string | null {
  const m = /^Bearer(?:\s+(.*))?$/i.exec((header ?? '').trim());
  return m ? (m[1] ?? '').trim() : null;
}

export function simpleUpdate(req: Request): Promise<Response> {
  return guardedPlain(async () => {
    const limited = await ipLimited(req);
    if (limited) return limited;
    const q = new URL(req.url).searchParams;
    const token = bearerToken(req.headers.get('authorization')) ?? q.get('token') ?? '';
    const answer = await ddnsUpdate(getDeps(), { token, sent: q.get('ip') ?? q.get('myip'), caller: clientIp(req) });
    return plain(answer);
  });
}

export function basicAuth(header: string | null): { user: string; pass: string } | null | 'none' {
  if (header === null || header.trim() === '') return 'none';
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
  if (!m) return null;
  const decoded = Buffer.from(m[1], 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  return i < 0 ? null : { user: decoded.slice(0, i), pass: decoded.slice(i + 1) };
}

export function podOfHostname(raw: string): string | null {
  const m = HOSTNAME_RE.exec(raw.trim().toLowerCase().replace(/\.$/, ''));
  return m ? m[1] : null;
}

const podOfUser = (raw: string): string => {
  const u = raw.trim().toLowerCase().replace(/\.$/, '');
  return u.endsWith(`.${ZONE}`) ? u.slice(0, -(ZONE.length + 1)) : u;
};

export function nicUpdate(req: Request): Promise<Response> {
  return guardedPlain(async () => {
    const limited = await ipLimited(req);
    if (limited) return limited;
    const auth = basicAuth(req.headers.get('authorization'));
    if (auth === 'none') return plain({ code: 'badauth' }, 401, { 'WWW-Authenticate': 'Basic realm="podu"' });
    if (auth === null) return plain({ code: 'badauth' });
    const q = new URL(req.url).searchParams;
    const hostnames = (q.get('hostname') ?? '').split(',').map((h) => h.trim()).filter(Boolean);
    if (hostnames.length === 0) return plain({ code: 'notfqdn' });
    if (hostnames.length > 1) return plain({ code: 'numhost', detail: 'One hostname per call.' });
    const pod = podOfHostname(hostnames[0]);
    if (!pod) return plain({ code: 'notfqdn' });
    if (podOfUser(auth.user) !== pod) return plain({ code: 'badauth' });
    const answer = await ddnsUpdate(getDeps(), { token: auth.pass, podName: pod, sent: q.get('myip'), caller: clientIp(req) });
    return plain(answer);
  });
}
