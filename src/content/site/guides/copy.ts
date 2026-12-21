import { CONTACTS, DASH_ORIGIN } from '@/content/policies/contacts';
import { POINT_RULE } from '@/content/policies/reserve';
import type { Guide } from './hosts';

/**
 * The words around the guides on /guides, /guides/<slug> and /guides/https. Guide markup (./rich-text.ts) unless a
 * field says otherwise. Kept as data so `npm run site:content` can export the same text the pages render.
 */

/** A sentence with one link to another site: `before` + space + the link + `after`. */
export type LinkLine = { before: string; link: { text: string; href: string }; after: string };

/** The last line of every "it doesn't work" list: write to support@. */
export const STILL_STUCK: LinkLine = {
  before: 'Still stuck? Write to',
  link: { text: CONTACTS.support, href: `mailto:${CONTACTS.support}` },
  after: '.',
};

export const GUIDES_INDEX = {
  title: 'Host guides',
  description:
    'Step-by-step guides to point your free podu.dev pod at Vercel, Netlify, GitHub Pages, Render, Cloudflare Pages, Railway, Fly.io, Replit, a homelab and more, verify it with Bluesky, Discord, GitHub or Search Console, get email, and set up HTTPS.',
  lead: `Claim a name first: it’s yours at once, and you point it from its page. ${POINT_RULE} Each guide shows what to set up at your host, the exact record we create, and what to check if it doesn’t work.`,
  callout: 'Every pod needs HTTPS: `.dev` names only load over HTTPS. Read [HTTPS for your pod](/guides/https) to see who issues the certificate.',
  troubleTitle: 'Not working yet?',
  trouble: [
    `Check the record: \`dig +short alice.podu.dev\`. No answer means it’s still setting up: check its status in [My Pods](${DASH_ORIGIN}/pods).`,
    'A certificate error usually clears within 15 minutes, once your host sees the record. See [HTTPS for your pod](/guides/https).',
    "`.dev` only loads over HTTPS. Plain `http://` links won’t open.",
    'Menu names at your host may differ slightly from these guides.',
  ],
} as const;

/** Headings and links on a guide page (also /guides/https). */
export const GUIDE_PAGE = {
  allGuides: 'All guides',
  inPodu: 'In Podu',
  httpsTitle: 'HTTPS',
  moreHttps: 'More on certificates: [HTTPS for your pod](/guides/https).',
  troubleTitle: "It doesn’t work?",
  claim: 'Claim a pod',
  /** The redesign's words: the table of contents, the previous/next guide links and the record block's copy button. */
  onThisPage: 'On this page',
  pager: { label: 'More guides', previous: 'Previous', next: 'Next' },
  copy: { idle: 'Copy value', done: 'Copied', failed: "Couldn’t copy. The value is selected, so you can copy it yourself." },
} as const;

/** The heading above a guide's setup steps. */
export const setupTitle = (guide: Pick<Guide, 'group' | 'label'>): string =>
  guide.group === 'advanced'
    ? 'At your DNS provider'
    : guide.label.startsWith('Your ')
      ? `On ${guide.label.replace(/^Your /, 'your ')} first`
      : `At ${guide.label} first`;
