import { absoluteHref, formatDate, licenceNote, parseInline } from './inline';
import type { Policy, PolicyBlock } from './types';
import { SITE_ORIGIN } from './contacts';

/** A policy string as Markdown: the same text, with on-site links made absolute. */
function inlineMarkdown(source: string, pagePath: string): string {
  return parseInline(source)
    .map((p) => (p.kind === 'link' ? `[${p.text}](${absoluteHref(p.href, pagePath)})` : p.text))
    .join('');
}

function blockMarkdown(block: PolicyBlock, pagePath: string): string {
  if (typeof block === 'string') return inlineMarkdown(block, pagePath);
  return block.list.map((item) => `- ${inlineMarkdown(item, pagePath)}`).join('\n');
}

/** The policy as a Markdown document (SECURITY.md for the security policy): title, date, summary, sections and the licence line. */
export function toMarkdown(policy: Policy): string {
  const path = `/${policy.slug}`;
  const out = [
    `# ${policy.title}`,
    `Last updated: ${formatDate(policy.updated)}`,
    `> ${inlineMarkdown(policy.summary, path)}`,
    ...policy.sections.flatMap((s) => [`## ${s.heading}`, ...s.blocks.map((b) => blockMarkdown(b, path))]),
    '---',
    `${inlineMarkdown(licenceNote(policy.slug), path)} Also published at [${SITE_ORIGIN.replace('https://', '')}${path}](${SITE_ORIGIN}${path}).`,
  ];
  return `${out.join('\n\n')}\n`;
}
