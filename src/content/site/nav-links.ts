import { DASH_ORIGIN } from '../policies/contacts';

/** The header's main links. Plain data (no React), so `npm run site:content` exports it too. Dashboard pages are absolute. */
export const NAV_LINKS = [
  { href: '/#how', label: 'How it works' },
  { href: '/guides', label: 'Host guides' },
  { href: '/lookup', label: 'Look up a pod' },
  { href: '/rules', label: 'Rules' },
  { href: `${DASH_ORIGIN}/pods`, label: 'My Pods' },
] as const;

/** The header's call to action: the full label, and the short one for narrow screens. */
export const CLAIM_LINK = { href: `${DASH_ORIGIN}/claim`, label: 'Claim your pod', short: 'Claim' } as const;

/** The static site's header link back in, for people who already have pods. */
export const SIGN_IN_LINK = { href: `${DASH_ORIGIN}/signin`, label: 'Sign in' } as const;

/** The footer's links, then the GitHub link and the one-line note. */
export const FOOTER_LINKS = [
  { href: '/faq', label: 'FAQ' },
  { href: '/terms', label: 'Terms' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/acceptable-use', label: 'Acceptable use' },
  { href: '/abuse', label: 'Abuse' },
  { href: '/security', label: 'Security' },
] as const;

export const FOOTER_GITHUB = { href: 'https://github.com/podu-dev', label: 'GitHub' } as const;

export const FOOTER_NOTE = 'Open source (MIT). Policies CC BY 4.0. Every pod is a public record in Look up.';

/** The footer's one-line description, under the wordmark: the primary tagline. */
export const FOOTER_DESCRIPTION = 'Your pod on the internet.';

/** Labels for the public site's page chrome: landmarks, the skip link and the phone menu button. */
export const CHROME_LABELS = {
  skipLink: 'Skip to content',
  home: 'Podu home',
  mainNav: 'Main',
  footerNav: 'Footer',
  menu: 'Menu',
  breadcrumb: 'Breadcrumb',
  launchNotice: 'Launch notice',
} as const;

/** The footer's link groups (the static site's footer). GitHub sits in the footer's bottom line, next to the support address. FOOTER_LINKS stays for the app's own one-row footer. */
export const FOOTER_GROUPS = [
  {
    title: 'Product',
    links: [
      { href: '/#how', label: 'How it works' },
      { href: '/guides', label: 'Host guides' },
      { href: '/lookup', label: 'Look up a pod' },
      { href: '/faq', label: 'FAQ' },
    ],
  },
  {
    title: 'Rules and policies',
    links: [
      { href: '/rules', label: 'Rules' },
      { href: '/acceptable-use', label: 'Acceptable use' },
      { href: '/terms', label: 'Terms' },
      { href: '/privacy', label: 'Privacy' },
      { href: '/security', label: 'Security' },
      { href: '/abuse', label: 'Report abuse' },
    ],
  },
] as const;
