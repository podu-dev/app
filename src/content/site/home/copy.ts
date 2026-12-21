import { DASH_ORIGIN } from '@/content/policies/contacts';
import { POINT_RULE } from '@/content/policies/reserve';
import { LAUNCH_DATE_TEXT } from '@/lib/launch';
import { LIMITS, RESERVE_DAYS } from '@/lib/pods/constants';

/**
 * The text of the home page. Fields named `body`, `desc` and `a` use the guide markup
 * (../guides/rich-text.ts: `backticks` are code); everything else is plain text. The host cards are in ./hosts.ts.
 * Kept as data so `npm run site:content` can export the same text the page renders.
 */
export const HOME = {
  hero: {
    eyebrow: 'Free subdomains for developers',
    title: 'Your pod on the internet.',
    lead: 'Get a short, free address for your project and point it at Vercel, Netlify, GitHub Pages, Render, Cloudflare Pages or your own server.',
  },
  how: {
    id: 'how',
    eyebrow: 'How it works',
    title: 'Claim, point, live.',
    steps: [
      {
        tag: '1 · Claim',
        title: 'Sign in with GitHub or GitLab, pick a name',
        body: `Only the name, and it’s yours at once. No waiting for review. Up to ${LIMITS.podsPerUser} pods per account (${LIMITS.earlyAccessPods} during early access).`,
      },
      {
        tag: '2 · Point',
        title: 'Paste the address your host gives you',
        body: `We create the CNAME or A records for you. You never touch DNS settings. ${POINT_RULE}`,
      },
      {
        tag: '3 · Live',
        title: 'Live in about a minute',
        body: 'Add `yourname.podu.dev` at your host and it issues HTTPS. Change or delete it any time in My Pods.',
      },
    ],
  },
  hosts: {
    eyebrow: 'One name, any host',
    title: 'Keep your project where it is.',
    more: { text: 'All host guides', href: '/guides' },
    /** The row of host links under the hero: `label`, a link per host card (./hosts.ts), then `all`. */
    chips: { label: 'Guides for', all: { text: 'All guides', href: '/guides' } },
  },
  deal: {
    eyebrow: 'The deal',
    title: 'Free, open, and kept clean.',
    text: 'One bad pod can get the whole domain blocked, so the rules are short and firm. Phishing, malware, spam, impersonation, URL shorteners and reselling are removed. We aim to act on clear phishing within 24 hours.',
    more: { text: 'Read the rules', href: '/rules' },
    items: [
      { term: 'Free forever', desc: 'No paid tiers, no ads, no catch.' },
      { term: 'Open', desc: 'MIT-licensed code. Every pod is a public record in Look up.' },
      { term: 'Any host', desc: 'We only point the name. Your code stays where it is.' },
      { term: 'Safe by default', desc: 'HTTPS-only `.dev`, automatic safety checks, daily scans for new pods.' },
    ],
  },
  questions: {
    title: 'Questions',
    more: { text: 'All questions', href: '/faq' },
    /** The first question is shown open. */
    items: [
      { q: 'Is it really free?', a: 'Yes. There are no paid tiers and no ads.' },
      { q: 'Do you host my website?', a: 'No. You host it anywhere; Podu points the name at it.' },
      {
        q: 'Do I get HTTPS?',
        a: "Yes. Your host issues the certificate. On your own server, use Let’s Encrypt. `.dev` addresses only work over HTTPS.",
      },
      { q: 'How many pods can I have?', a: `Up to ${LIMITS.podsPerUser} per person, ${LIMITS.earlyAccessPods} during early access.` },
      {
        q: 'Can I use it for email?',
        // Early access: "from <launch date>" comes out at launch.
        a: `Yes, on request, from ${LAUNCH_DATE_TEXT}. Point your pod at your own server (A records), then ask for email (MX) records from My Pods. A person checks each request. Sending spam gets the pod taken down.`,
      },
      {
        q: 'What if I stop using my pod?',
        a: `A new pod that isn’t pointed within ${RESERVE_DAYS} days is released. Pods that point at nothing for 14 days are released too. If your site doesn’t answer for 90 days, we email you a warning and release the pod 14 days later if it still doesn’t answer.`,
      },
    ],
  },
  closing: {
    title: 'Every project needs a pod.',
    sub: 'Claim yours in under a minute.',
    cta: { text: 'Claim your pod', href: `${DASH_ORIGIN}/claim` },
  },
  /** The "example pod" figure: a pod on GitHub Pages that is also a Bluesky handle, showing the records Podu creates. */
  example: {
    label: 'Example pod',
    pod: 'alice',
    status: 'Live',
    from: 'your pod',
    arrow: 'CNAME',
    to: 'your host',
    recordsLabel: 'Records we created for alice',
    records: [
      { name: 'alice', type: 'CNAME', value: 'alice.github.io' },
      { name: '_atproto.alice', type: 'TXT', value: 'did=did:plc:…' },
    ],
    caption: "Sign in with GitHub or GitLab, claim the name, point it at your host, and it’s live in about a minute.",
  },
} as const;
