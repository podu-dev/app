/**
 * Secret scan for the published copy of the source. Pure functions over one file at a time, so the publish script
 * and its tests share them. A finding is `{ line, kind, match }`; callers print only `preview(match)`.
 */
import { isIPv6 } from 'node:net';

/** Files whose name alone means they must never be published. */
const SECRET_FILE_NAMES = [
  [/^\.env/, 'env file'],
  [/\.(?:pem|key|p12|pfx|jks|keystore)$/i, 'key file'],
  [/^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/, 'ssh key file'],
];

/** The kind of secret a file name signals, or null. */
export function secretFileName(path) {
  const base = path.split('/').pop() ?? path;
  for (const [re, kind] of SECRET_FILE_NAMES) if (re.test(base)) return kind;
  return null;
}

const BINARY_EXT = /\.(?:png|jpe?g|gif|ico|webp|avif|bmp|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|wasm)$/i;

/** True for files that are not scanned line by line (by extension, or a NUL byte near the start). */
export function isBinary(path, buf) {
  if (BINARY_EXT.test(path)) return true;
  return buf.subarray(0, 8000).includes(0);
}

/** At most the first 4 characters of a match, so a report never repeats a secret. */
export const preview = (match) => `${match.slice(0, 4)}…`;

/** Fixed-shape tokens: each kind is recognisable from the token alone. */
const TOKEN_RULES = [
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g],
  ['API key (sk-)', /(?<![\w-])sk-[A-Za-z0-9_-]{20,}/g],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['Slack token', /\bxox[abpr]-[A-Za-z0-9-]{10,}/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}/g],
  ['JWT', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g],
  ['Azure client secret', /(?<![\w.~-])[A-Za-z0-9_.-]{3}\dQ~[A-Za-z0-9_.~-]{30,40}(?![\w.~-])/g],
  ['Supabase secret key', /\bsb_secret_[A-Za-z0-9_-]{20,}/g],
  ['base64 key or certificate', /(?<![A-Za-z0-9+/])MII[A-Za-z0-9+/]{60,}={0,2}/g],
];

/**
 * Host names that can never belong to a real service (RFC 2606 / RFC 6761 names, and example.com/org/net), so a
 * password or address on them is a sample, not a credential.
 */
const RESERVED_HOST = /(?:^|\.)(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/i;

const DB_SCHEME = /^(?:postgres(?:ql)?|libsql|mysql|mariadb|mongodb(?:\+srv)?|rediss?)$/i;
/** A URL with a user name and password before the host; template placeholders (`${…}`, `<…>`) are not credentials. */
const URL_CREDS = /\b([a-z][a-z0-9+.-]*):\/\/([^\s:@/'"`<>]+):([^\s@/'"`<>]+)@([^\s/'"`<>:?#]+)/gi;

/**
 * Long random-looking values assigned to a name that says secret, token, key, password, salt or credential.
 * Thresholds: at least 24 characters from the base64/URL-safe alphabet, and either (a) upper case, lower case and a
 * digit with a Shannon entropy of at least 4.0 bits per character, or (b) 32+ hex digits with at least 3.5 bits.
 * Test values written as words with dashes ("cron-secret-value-1234") stay below these.
 */
const NAMED_QUOTED = /\b\w*(?:secret|token|key|passw(?:or)?d|pwd|salt|credential)\w*['"]?\s*[:=]\s*['"`]([A-Za-z0-9+/=_-]{24,})['"`]/gi;
const NAMED_ENV = /\b[A-Z][A-Z0-9_]*(?:SECRET|TOKEN|KEY|PASSWORD|SALT)\s*=\s*([A-Za-z0-9+/=_-]{24,})(?=\s|$)/g;
/** The same names with an unquoted value in any case (YAML `api_key: …`, shell `export auth_secret=…`). */
const NAMED_BARE = /\b\w*(?:secret|token|key|passw(?:or)?d|pwd|salt|credential)\w*\s*[:=]\s*([A-Za-z0-9+/=_~-]{24,})(?=\s|$|[,;])/gi;
/** `Authorization: Bearer …` with a literal token. */
const BEARER = /\bBearer\s+([A-Za-z0-9._~+/=-]{20,})/g;
/** A URL query parameter whose name says token, key, secret, signature, password or auth (`?token=…`, `&authToken=…`). */
const QUERY_SECRET = /[?&][\w-]*(?:token|key|secret|sig|signature|passw(?:or)?d|pwd|auth)[\w-]*=([A-Za-z0-9._~+/%-]{20,})/gi;

function entropy(s) {
  const counts = new Map();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / s.length) * Math.log2(n / s.length);
  return bits;
}

export function looksRandom(v) {
  if (/^[0-9a-f]{32,}$/i.test(v)) return entropy(v) >= 3.5;
  return /[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v) && entropy(v) >= 4.0;
}

/** Dotted quads with plain decimal octets; neighbours that make it part of a version or name are excluded. */
const IPV4 = /(?<![\w.@-])(?<!(?:^|[^/])\/)((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})(?![\w-]|\.\d)/g;

const ip = (s) => s.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const cidr = (s) => {
  const [base, bits] = s.split('/');
  const size = 2 ** (32 - Number(bits));
  return (n) => n >= ip(base) && n < ip(base) + size;
};

/** Documentation ranges (RFC 5737) and the unspecified/loopback addresses: fine anywhere. */
const IP_ANYWHERE = ['192.0.2.0/24', '198.51.100.0/24', '203.0.113.0/24', '127.0.0.1/32', '0.0.0.0/32'].map(cidr);
/**
 * Public DNS resolver addresses (Google, Cloudflare, Quad9). Tests need a real public unicast address, because the
 * app rejects documentation ranges as targets; these belong to well-known public services, never to a Podu server.
 */
const IP_PUBLIC_SAMPLES = new Set(['8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9']);
/**
 * Google Public DNS's own block, for tests that need many distinct public addresses (address changes, races). It is
 * Google's, never a Podu server's, and is accepted in tests only.
 */
const IP_PUBLIC_TEST_RANGE = cidr('8.8.4' + '.0/24');
/**
 * Private and reserved ranges: validation fixtures, allowed only in tests and the network helpers. Written as a
 * range (`a.b.c.d/nn`) they are allowed anywhere, since a range names no host.
 */
const IP_RESERVED = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16',
  '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4',
].map(cidr);
const RESERVED_IP_PATHS = /^(?:tests\/|src\/lib\/net\/)/;

/**
 * IPv6 candidates (two or more colons, hex groups), confirmed with `net.isIPv6`. Documentation (2001:db8::/32,
 * 3fff::/20), loopback, unspecified and the public samples below are fine anywhere; unique-local, link-local,
 * multicast and IPv4-embedding addresses only where reserved IPv4 is (a mapped `::ffff:a.b.c.d` is left to the IPv4
 * rule); a range (`…/nn`) anywhere; anything else is a public address.
 */
const IPV6 = /(?<![\w:.])((?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4})(?![\w:]|\.\w)/g;
function ipv6Groups(addr) {
  const [head, tail] = addr.includes('::') ? addr.split('::') : [addr, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return groups.map((g) => parseInt(g || '0', 16));
}
/** Public resolver addresses (Google, Cloudflare, Quad9) and Cloudflare's 2606:4700::1111, used as public samples. */
const IPV6_PUBLIC_SAMPLES = new Set(
  ['2001:4860:4860::8888', '2606:4700::1111', '2001:4860:4860::8844', '2606:4700:4700::1111', '2606:4700:4700::1001', '2620:fe::fe', '2620:fe::9'].map((a) =>
    ipv6Groups(a).join(':'),
  ),
);
function ipv6Kind(addr) {
  const g = ipv6Groups(addr.toLowerCase());
  if (g.every((x) => x === 0) || (g.slice(0, 7).every((x) => x === 0) && g[7] === 1)) return 'ok';
  if (IPV6_PUBLIC_SAMPLES.has(g.join(':'))) return 'ok';
  if ((g[0] === 0x2001 && g[1] === 0x0db8) || (g[0] === 0x3fff && g[1] < 0x1000)) return 'ok';
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00) return 'reserved';
  if (g.slice(0, 5).every((x) => x === 0)) return 'reserved';
  return 'public';
}

/** Addresses on Podu's own domain, example domains, reserved names and GitHub's no-reply addresses. */
const EMAIL = /(?<![\w.%+-])[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})(?![\w-])/g;
const EMAIL_OK_DOMAIN = /(?:^|\.)(?:podu\.dev|users\.noreply\.github\.com)$/i;

function emailAllowed(addr, domain) {
  if (EMAIL_OK_DOMAIN.test(domain) || RESERVED_HOST.test(domain)) return true;
  return addr.toLowerCase() === 'noreply@github.com';
}

/**
 * Every secret-like string in one text file.
 * @param {string} path repository-relative path
 * @param {string} text file contents
 * @returns {{ line: number, kind: string, match: string }[]}
 */
export function scanSecrets(path, text) {
  const out = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const add = (kind, match) => out.push({ line: i + 1, kind, match });
    for (const [kind, re] of TOKEN_RULES) for (const m of line.matchAll(re)) add(kind, m[0]);

    for (const m of line.matchAll(URL_CREDS)) {
      const [whole, scheme, user, pass, host] = m;
      if (/[${}<>]/.test(user + pass)) continue;
      if (RESERVED_HOST.test(host)) continue;
      add(DB_SCHEME.test(scheme) ? 'database URL with password' : 'URL with credentials', whole);
    }

    const seen = new Set();
    for (const re of [NAMED_QUOTED, NAMED_ENV, NAMED_BARE, BEARER, QUERY_SECRET])
      for (const m of line.matchAll(re))
        if (!seen.has(m[1]) && looksRandom(m[1].replace(/[.~%]/g, ''))) {
          seen.add(m[1]);
          add('high-entropy secret', m[1]);
        }

    for (const m of line.matchAll(IPV4)) {
      const addr = m[1];
      if (/"version"\s*:\s*"[^"]*$/.test(line.slice(0, m.index))) continue;
      const n = ip(addr);
      if (IP_ANYWHERE.some((r) => r(n)) || IP_PUBLIC_SAMPLES.has(addr)) continue;
      if (IP_PUBLIC_TEST_RANGE(n) && path.startsWith('tests/')) continue;
      if (IP_RESERVED.some((r) => r(n))) {
        const isRange = /^\/\d/.test(line.slice(m.index + addr.length));
        if (!isRange && !RESERVED_IP_PATHS.test(path)) add('reserved IPv4 outside tests', addr);
        continue;
      }
      add('public IPv4', addr);
    }

    for (const m of line.matchAll(IPV6)) {
      const addr = m[1];
      if (!isIPv6(addr) || /^\/\d/.test(line.slice(m.index + addr.length))) continue;
      const kind = ipv6Kind(addr);
      if (kind === 'public') add('public IPv6', addr);
      else if (kind === 'reserved' && !RESERVED_IP_PATHS.test(path)) add('reserved IPv6 outside tests', addr);
    }

    for (const m of line.matchAll(EMAIL)) if (!emailAllowed(m[0], m[1])) add('email address', m[0]);
  });
  return out;
}
