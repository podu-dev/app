import { APP_REPO_URL, CC_BY_URL, SITE_ORIGIN } from './contacts';
import type { PolicySlug } from './types';

/** One piece of a policy string: plain text, or a link written as [text](url). */
export type InlinePart = { kind: 'text'; text: string } | { kind: 'link'; text: string; href: string };

const LINK_RE = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;

/** Splits a policy string into text and links. Only [text](url) is markup; everything else is plain text. */
export function parseInline(source: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let last = 0;
  for (const m of source.matchAll(LINK_RE)) {
    if (m.index > last) parts.push({ kind: 'text', text: source.slice(last, m.index) });
    parts.push({ kind: 'link', text: m[1], href: m[2] });
    last = m.index + m[0].length;
  }
  if (last < source.length) parts.push({ kind: 'text', text: source.slice(last) });
  return parts;
}

/** The same string with its links' markup removed, as a reader sees it. */
export const plainText = (source: string): string => parseInline(source).map((p) => p.text).join('');

/** Links that leave www.podu.dev (http/https only; mailto and on-site paths are not external). */
export const isExternal = (href: string): boolean => /^https?:\/\//.test(href) && !href.startsWith(`${SITE_ORIGIN}/`);

/** Turns an on-site link into an absolute one: `/abuse` and `#appeals` (on page `pagePath`) become https://www.podu.dev/... */
export function absoluteHref(href: string, pagePath: string): string {
  if (href.startsWith('#')) return `${SITE_ORIGIN}${pagePath}${href}`;
  if (href.startsWith('/')) return `${SITE_ORIGIN}${href}`;
  return href;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** `2026-11-18` → `18 November 2026`, without depending on the runtime's locale or time zone. */
export function formatDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw new Error(`Bad policy date: ${iso}`);
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/**
 * The licence line at the end of a policy, in the same markup. Every policy is CC BY 4.0; its source is the app repo,
 * where the security policy is also SECURITY.md.
 */
export function licenceNote(slug: PolicySlug): string {
  const app = `[github.com/podu-dev/app](${APP_REPO_URL})`;
  const source = slug === 'security' ? `${app} (SECURITY.md)` : app;
  return `This policy is licensed under [CC BY 4.0](${CC_BY_URL}). Source: ${source}.`;
}
