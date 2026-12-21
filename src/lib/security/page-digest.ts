/**
 * A compact, plain-text digest of one HTML page for the AI page check: the title, the meta description, every form
 * (where it sends and what it asks for), the hosts of external links, a redirect if the page answered with one, and the
 * visible text. Regular expressions only: no DOM, no scripts run, no images. The digest is data for a classifier and is
 * never shown to anyone.
 */

export const DIGEST_MAX_CHARS = 12_000;
const LINK_HOSTS_MAX = 20;
const FORMS_MAX = 10;
const FIELD_MAX = 300;

export type PageInput = {
  /** The URL that was read, e.g. https://name.podu.dev/. */
  url: string;
  /** The response body as text (already capped by the caller); '' for none. */
  body: string;
  /** The redirect target when the page answered with a redirect (not followed), else null. */
  location: string | null;
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8}|#39);/gi, (m, code: string) => {
    const lower = code.toLowerCase();
    if (lower in ENTITIES) return ENTITIES[lower];
    const n = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : lower.startsWith('#') ? parseInt(lower.slice(1), 10) : NaN;
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const clean = (s: string, max = FIELD_MAX) => cut(collapse(decodeEntities(s)), max);

/** The value of one attribute in a tag's source, or null. */
function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

/** The host a link or form action points to, resolved against the page; null when it is not an http(s) URL. */
function hostOf(raw: string, base: URL): string | null {
  try {
    const u = new URL(raw.trim(), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

// Parts of a page that never show as text.
const HIDDEN = /<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi;
const COMMENTS = /<!--[\s\S]*?-->/g;
const CARD_HINT = /card|cc-?(number|num|exp|csc)|cvv|cvc|expiry|security.?code/i;

function inputKind(tag: string): string {
  const type = (attr(tag, 'type') ?? 'text').toLowerCase();
  const hints = [attr(tag, 'name'), attr(tag, 'id'), attr(tag, 'autocomplete'), attr(tag, 'placeholder')].filter(Boolean).join(' ');
  if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'image' || type === 'reset') return '';
  if (CARD_HINT.test(hints)) return 'card';
  if (type === 'password' || type === 'email' || type === 'tel') return type;
  if (/pass(word)?|pwd/i.test(hints)) return 'password';
  if (/e-?mail|login|user/i.test(hints)) return 'email';
  return type;
}

function formsOf(html: string, base: URL): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<form\b([^>]*)>([\s\S]*?)(?:<\/form\s*>|$)/gi)) {
    if (out.length >= FORMS_MAX) break;
    const action = attr(`<form ${m[1]}>`, 'action');
    const method = (attr(`<form ${m[1]}>`, 'method') ?? 'get').toLowerCase();
    const target = action && action.trim() ? (hostOf(action, base) ?? 'a non-web address') : 'this page';
    const kinds = [...m[2].matchAll(/<input\b[^>]*>/gi)].map((i) => inputKind(i[0])).filter(Boolean);
    if (/<textarea\b/i.test(m[2])) kinds.push('textarea');
    const fields = [...new Set(kinds)].join(', ') || 'none';
    out.push(`form (${method}) sends to ${target}; fields: ${fields}`);
  }
  return out;
}

function linkHosts(html: string, base: URL): string[] {
  const counts = new Map<string, number>();
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = attr(m[0], 'href');
    const host = href ? hostOf(href, base) : null;
    if (host && host !== base.hostname) counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, LINK_HOSTS_MAX)
    .map(([h, n]) => (n > 1 ? `${h} (${n})` : h));
}

function visibleText(html: string): string {
  const body = html.replace(COMMENTS, ' ').replace(HIDDEN, ' ');
  return collapse(decodeEntities(body.replace(/<[^>]*>/g, ' ')));
}

/** The digest, at most DIGEST_MAX_CHARS characters. Everything comes from the page itself; nothing is followed. */
export function pageDigest(page: PageInput): string {
  const base = new URL(page.url);
  const html = page.body;
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1];
  const metaTag = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((t) => /^(description|og:description)$/i.test(attr(t, 'name') ?? attr(t, 'property') ?? ''));
  const description = metaTag ? attr(metaTag, 'content') : null;
  const lines: string[] = [`URL: ${page.url}`];
  if (page.location !== null) {
    const host = hostOf(page.location, base);
    const where = host === null ? 'a non-web address' : host === base.hostname ? 'the same host' : `another host (${host})`;
    lines.push(`Redirects to: ${clean(page.location)} (${where})`);
  }
  if (title) lines.push(`Title: ${clean(title)}`);
  if (description) lines.push(`Description: ${clean(description)}`);
  const forms = formsOf(html, base);
  if (forms.length) lines.push('Forms:', ...forms.map((f) => `- ${f}`));
  const links = linkHosts(html, base);
  if (links.length) lines.push(`External link hosts: ${links.join(', ')}`);
  const head = lines.join('\n');
  const room = DIGEST_MAX_CHARS - head.length - '\nText: '.length;
  const text = room > 0 ? cut(visibleText(html), room - 1) : '';
  return cut(text ? `${head}\nText: ${text}` : head, DIGEST_MAX_CHARS - 1);
}
