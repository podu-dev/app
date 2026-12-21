import { APP_REPO_URL, CC_BY_URL, REPORT_URL } from '@/content/policies/contacts';
import { LIMITS, RESERVE_DAYS } from '@/lib/pods/constants';

/**
 * The text of /rules around the limits table and request checklists (those are in ./limits.ts). Plain strings unless a
 * field says otherwise. Kept as data so `npm run site:content` can export the same text the page renders.
 */

/** A sentence with one link: `before` + space + the link + `after`. */
type LinkLine = { before: string; link: { text: string; href: string }; after: string };

export const RULES_PAGE = {
  title: 'Rules',
  description:
    "What’s not allowed on podu.dev, the limits, how email and nameserver requests are checked, the official podu.dev names, and a short summary of each policy.",
  /** Guide markup: the `code` part is shown in the monospace font. */
  lead: "One bad pod can get all of `podu.dev` blocked by browsers, which breaks everyone’s pod. So these rules are short, and we enforce them.",
  /** The page's sections, in order: the "On this page" links and the section headings. */
  sections: [
    { id: 'acceptable-use', title: "What’s not allowed" },
    { id: 'limits', title: 'Limits' },
    { id: 'requests', title: 'Email and nameserver requests' },
    { id: 'official-names', title: 'Official podu.dev names' },
    { id: 'policies', title: 'Policies' },
    { id: 'open-source', title: 'Open source & transparency' },
    { id: 'report', title: 'Report abuse' },
  ],
  tocTitle: 'On this page',
  notAllowed: [
    { title: 'Phishing and fake logins.', text: 'Anything that collects passwords or payment details under false pretences.' },
    { title: 'Malware.', text: 'Serving or linking to harmful downloads.' },
    { title: 'Impersonation.', text: "Pretending to be a company, brand or person you aren’t." },
    { title: 'Spam and scams.', text: 'Including crypto giveaways and illegal content.' },
    { title: 'URL shorteners.', text: 'No redirect farms or link shorteners.' },
    { title: 'Reselling.', text: "Pods aren’t for sale or rent." },
  ],
  acceptableUseLink: { text: 'Read the full Acceptable Use Policy', href: '/acceptable-use' },
  limitsIntro: 'These are the limits the service enforces.',
  limitsTable: { caption: 'Podu limits', what: 'What', limit: 'Limit' },
  /** Followed by REQUEST_REVIEW from ./limits.ts in the same paragraph. */
  requestsIntro: 'Email (MX) records and your own nameservers (NS) are added only on request, from My Pods.',
  acceptedTitle: 'What we accept',
  refusedTitle: 'What we refuse',
  officialNamesLabel: 'Official names',
  /** One short summary per policy. The ids are old anchors (the footer used to link to #terms, #privacy and #report). */
  policySummaries: [
    {
      id: 'terms',
      title: 'Terms of Service',
      href: '/terms',
      text: `Podu is free and comes as is, with no uptime promise. You need to be 13 or older (under 18 with a parent’s or guardian’s permission) and sign in with a GitHub or GitLab account at least ${LIMITS.minAccountAgeDays} days old. You can hold ${LIMITS.podsPerUser} pods by default, per person. A pod you claim is yours at once; point it within ${RESERVE_DAYS} days or it’s released. Email and own nameservers are on request, checked by a person, and approved unless the pod name is tied to a well-known brand or trademark. Pods that stop working are warned, then released.`,
    },
    {
      id: 'privacy',
      title: 'Privacy Policy',
      href: '/privacy',
      text: `Your pod’s name, where it points and part of your username are public. We keep little else, delete logs, closed reports and decided requests after 30 days, and use only sign-in cookies plus bot checks: reCAPTCHA on the claim and [report forms](${REPORT_URL}), Turnstile on the name check and Look up. You can delete your account yourself.`,
    },
    {
      id: 'abuse',
      title: 'Abuse, takedowns and appeals',
      href: '/abuse',
      text: `Report a pod with [the form](${REPORT_URL}) or by email. A person reviews every report. Owners are told why a pod came down and can appeal within 30 days.`,
    },
    {
      id: 'security',
      title: 'Security policy',
      href: '/security',
      text: 'Found a security problem in Podu? Email security@podu.dev. Good-faith research that follows the rules is welcome.',
    },
  ],
  openIntro: 'Podu is free and open by design.',
  open: [
    'No ads, no tracking, no analytics.',
    "We don’t sell data, and there are no paid tiers.",
    'Every pod is a public record in Look up.',
    'We publish takedown and release counts every month at www.podu.dev/transparency.',
  ],
  /** After `open`: the code licence, then the policy licence (its link carries rel="noopener"). */
  openCode: { before: 'The code is MIT licensed on GitHub at', link: { text: 'podu-dev/app', href: APP_REPO_URL }, after: ', public from launch day.' } as LinkLine,
  openPolicies: { before: 'The policies are licensed under', link: { text: 'CC BY 4.0', href: CC_BY_URL }, after: '. Reuse them, with credit.' } as LinkLine,
  lookupLink: { text: 'Look up a pod', href: '/lookup' },
  reportMoved: 'Reports go through their own form. How takedowns and appeals work is on the abuse page.',
  reportLink: { text: 'Open the report form', href: REPORT_URL },
} as const;
