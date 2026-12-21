/**
 * The guide markup as data, without React: `npm run site:content` exports these parts and the static site renders them.
 * `backticks` are code, `alice.podu.dev` is the example pod address, and `[text](/path)` links to another Podu page.
 * Only paths that start with a single `/` become links (not `//` or `/\`: browsers read both as another site), plus
 * pages of the dashboard written in full (`[text](https://dash.podu.dev/pods)`, so www links there directly); anything
 * else (an outside URL, link syntax inside code) stays text.
 *
 * Plain Node loads this file too (scripts/site-content.mts): no `@/` imports.
 */
import { DASH_ORIGIN } from '../../policies/contacts';

export type RichPart =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'pod'; name: string; text: string }
  | { kind: 'link'; text: string; href: string };

/** A link target: a site path (one leading `/`), or a dashboard page in full. */
const DASH = DASH_ORIGIN.replace(/[.]/g, '\\.');
const TARGET = `(?:\\/(?![/\\\\])|${DASH}\\/)[^)\\s]*`;
const SPLIT_RE = new RegExp(`(\`[^\`]+\`|\\[[^\\]]+\\]\\(${TARGET}\\)|alice\\.podu\\.dev)`);
const LINK_RE = new RegExp(`^\\[([^\\]]+)\\]\\((${TARGET})\\)$`);
const EXAMPLE_POD = 'alice';

/** Splits guide text into text, code, pod-address and on-site link parts. Empty pieces are dropped. */
export function parseGuideText(text: string): RichPart[] {
  const parts: RichPart[] = [];
  for (const piece of text.split(SPLIT_RE)) {
    if (piece === '') continue;
    if (piece === `${EXAMPLE_POD}.podu.dev`) {
      parts.push({ kind: 'pod', name: EXAMPLE_POD, text: piece });
      continue;
    }
    if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 1) {
      parts.push({ kind: 'code', text: piece.slice(1, -1) });
      continue;
    }
    const link = LINK_RE.exec(piece);
    parts.push(link ? { kind: 'link', text: link[1], href: link[2] } : { kind: 'text', text: piece });
  }
  return parts;
}

/** Guide text as plain text (meta tags): backticks dropped, links reduced to their text. */
export const plainGuideText = (text: string): string => text.replace(/`/g, '').replace(new RegExp(`\\[([^\\]]+)\\]\\(${TARGET}\\)`, 'g'), '$1');
