import { CONTACTS, SITE_ORIGIN } from './contacts';
import type { PolicySlug } from './types';

/**
 * The page title and meta description of each policy page (`/<slug>`). The abuse page is titled for its report form,
 * so its page title differs from the policy's own title. Plain Node loads this file too: relative imports only.
 */
export const POLICY_PAGES: Readonly<Record<PolicySlug, { title: string; description: string }>> = {
  terms: {
    title: 'Terms of Service',
    description:
      'The rules for using Podu, the free name.podu.dev service: who can use it, pod limits, what we can do and the limits on our liability.',
  },
  privacy: {
    title: 'Privacy Policy',
    description:
      'What Podu collects when you sign in with GitHub or GitLab and claim a pod, what is public, how long we keep it, cookies and your rights.',
  },
  'acceptable-use': {
    title: 'Acceptable Use Policy',
    description: "What you can and can't do with a podu.dev pod: no phishing, malware, scams, spam, impersonation or squatting.",
  },
  abuse: {
    title: 'Report abuse',
    description:
      'Report a podu.dev pod used for phishing, malware, scams or impersonation, and see how takedowns, appeals and transparency reports work.',
  },
  security: {
    title: 'Security policy',
    description: 'How to report a security problem in Podu, what is in scope, safe harbour for good-faith research and coordinated disclosure.',
  },
};

/**
 * The report section on /abuse, above the policy text, and the /report page (the form on its own). `email` is a sentence
 * with the abuse address and one link, to how reports are handled (every report goes through the form or abuse@ to the
 * support desk). `formLink` labels a link or button to the form, for a page that shows the section without the form
 * (the public site's /abuse). `page` is /report's meta description.
 */
export const ABUSE_REPORT = {
  id: 'report',
  title: 'Report a pod',
  note: "You don't need an account. Reports stay private.",
  formLink: 'Open the report form',
  page: {
    description: 'Report a podu.dev pod used for phishing, malware, scams or impersonation. No account needed; reports stay private.',
  },
  email: {
    before: 'Prefer email? Write to',
    address: CONTACTS.abuse,
    middle: '. Read',
    link: { text: 'what happens after you report', href: `${SITE_ORIGIN}/abuse#what-happens` },
    after: '.',
  },
} as const;
