/**
 * The Microsoft sign-in's permissions. Sign-in asks for mail and OneDrive files; a refresh asks only for what that
 * connection was granted (the token response's `scope`, kept on the row), so a connection made before the files
 * permission existed keeps refreshing with the mail permissions alone and never fails for an unconsented one.
 */

const GRAPH = 'https://graph.microsoft.com/';
/** What a connection without stored scopes was granted: the mail permissions. */
export const MAIL_SCOPE = `openid offline_access ${GRAPH}User.Read ${GRAPH}Mail.Send`;
export const FILES_SCOPE = `${GRAPH}Files.ReadWrite`;
/** What Connect Outlook asks for. */
export const SIGN_IN_SCOPE = `${MAIL_SCOPE} ${FILES_SCOPE}`;

const TOKEN_RE = /^[A-Za-z0-9_.:/-]{1,200}$/;
const PERMISSION_RE = /^[A-Za-z][A-Za-z0-9.]{0,99}$/;
const MAX_TOKENS = 40;
const MAX_STORED = 2000;
/** Permissions in the order a refresh lists them; others follow alphabetically. */
const ORDER = ['user.read', 'mail.send', 'files.readwrite'];
const FILES = new Set(['files.readwrite', 'files.readwrite.all']);
const OIDC = new Set(['openid', 'offline_access', 'profile', 'email']);

/**
 * The `scope` of a token response, safe to store: only space-separated tokens of letters, digits and `_ . : / -`,
 * duplicates dropped, at most 40. Null when nothing usable is left.
 */
export function sanitizeScopes(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const tokens = [...new Set(raw.split(/\s+/).filter((t) => TOKEN_RE.test(t)))].slice(0, MAX_TOKENS);
  const joined = tokens.join(' ');
  return joined && joined.length <= MAX_STORED ? joined : null;
}

/** A Graph permission's short name (`Mail.Send`) from a scope token, or null for OpenID scopes and other APIs. */
function graphPermission(token: string): string | null {
  if (OIDC.has(token.toLowerCase())) return null;
  const name = token.toLowerCase().startsWith(GRAPH) ? token.slice(GRAPH.length) : token;
  return PERMISSION_RE.test(name) ? name : null;
}

/** The Graph permissions in a stored scope string, without duplicates (case-insensitive), in refresh order. */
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

/**
 * The scope a refresh asks for: `openid offline_access` plus the connection's granted Graph permissions as full URIs.
 * No stored scopes (or none from Graph) → the mail permissions it was always refreshed with.
 */
export function scopeForRefresh(granted: string | null): string {
  const perms = permissions(granted);
  if (perms.length === 0) return MAIL_SCOPE;
  return ['openid', 'offline_access', ...perms.map((p) => GRAPH + p)].join(' ');
}

/** The connection was granted OneDrive file access (Files.ReadWrite or Files.ReadWrite.All). */
export const hasFilesScope = (granted: string | null): boolean => permissions(granted).some((p) => FILES.has(p.toLowerCase()));
