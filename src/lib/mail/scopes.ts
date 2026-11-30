const GRAPH = 'https://graph.microsoft.com/';
export const MAIL_SCOPE = `openid offline_access ${GRAPH}User.Read ${GRAPH}Mail.Send`;
export const FILES_SCOPE = `${GRAPH}Files.ReadWrite`;
export const SIGN_IN_SCOPE = `${MAIL_SCOPE} ${FILES_SCOPE}`;

const TOKEN_RE = /^[A-Za-z0-9_.:/-]{1,200}$/;
const PERMISSION_RE = /^[A-Za-z][A-Za-z0-9.]{0,99}$/;
const MAX_TOKENS = 40;
const MAX_STORED = 2000;
const ORDER = ['user.read', 'mail.send', 'files.readwrite'];
const FILES = new Set(['files.readwrite', 'files.readwrite.all']);
const OIDC = new Set(['openid', 'offline_access', 'profile', 'email']);

export function sanitizeScopes(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const tokens = [...new Set(raw.split(/\s+/).filter((t) => TOKEN_RE.test(t)))].slice(0, MAX_TOKENS);
  const joined = tokens.join(' ');
  return joined && joined.length <= MAX_STORED ? joined : null;
}

function graphPermission(token: string): string | null {
  if (OIDC.has(token.toLowerCase())) return null;
  const name = token.toLowerCase().startsWith(GRAPH) ? token.slice(GRAPH.length) : token;
  return PERMISSION_RE.test(name) ? name : null;
}

function permissions(granted: string | null): string[] {
  if (!granted) return [];
  const seen = new Map<string, string>();
  for (const t of granted.split(' ')) {
    const p = graphPermission(t);
    if (p && !seen.has(p.toLowerCase())) seen.set(p.toLowerCase(), p);
  }
  const rank = (p: string) => (ORDER.includes(p) ? ORDER.indexOf(p) : ORDER.length);
  return [...seen.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([, p]) => p);
}

export function scopeForRefresh(granted: string | null): string {
  const perms = permissions(granted);
  if (perms.length === 0) return MAIL_SCOPE;
  return ['openid', 'offline_access', ...perms.map((p) => GRAPH + p)].join(' ');
}

export const hasFilesScope = (granted: string | null): boolean => permissions(granted).some((p) => FILES.has(p.toLowerCase()));
