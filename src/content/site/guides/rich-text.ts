import { DASH_ORIGIN } from '../../policies/contacts';

export type RichPart =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'pod'; name: string; text: string }
  | { kind: 'link'; text: string; href: string };

const DASH = DASH_ORIGIN.replace(/[.]/g, '\\.');
const TARGET = `(?:\\/(?![/\\\\])|${DASH}\\/)[^)\\s]*`;
const SPLIT_RE = new RegExp(`(\`[^\`]+\`|\\[[^\\]]+\\]\\(${TARGET}\\)|alice\\.podu\\.dev)`);
const LINK_RE = new RegExp(`^\\[([^\\]]+)\\]\\((${TARGET})\\)$`);
const EXAMPLE_POD = 'alice';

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

export const plainGuideText = (text: string): string => text.replace(/`/g, '').replace(new RegExp(`\\[([^\\]]+)\\]\\(${TARGET}\\)`, 'g'), '$1');
