import { REPORT_URL } from './contacts';

/**
 * The only websites Podu itself runs under podu.dev. Apart from a few technical names that Podu keeps for its own email
 * and services and for domain checks (PLATFORM_LABELS in src/lib/dns/protected.ts, plus TECHNICAL_NAMES from
 * src/lib/pods/reserved.ts, which protected.ts also refuses; `_vercel` is the shared name where users publish their own
 * host checks), every other name under podu.dev is a pod run by one of its users.
 * Shown on /rules and in the abuse policy so people can spot a pod that pretends to be Podu.
 * Plain Node loads this file too (scripts/security-md.mts): relative imports only.
 */
export const OFFICIAL_NAMES = ['www.podu.dev', 'dash.podu.dev', 'podu.dev'] as const;

/** One line for the policy texts, in the policy markup. */
export const OFFICIAL_NAMES_TEXT =
  `The only websites Podu runs are www.podu.dev, dash.podu.dev, where you sign in and manage your pods, and podu.dev, which redirects to www.podu.dev. Apart from a few technical names that Podu keeps for its own email and services and for domain checks (like _psl, and _vercel, where users publish their own host checks), every other name under podu.dev is a pod run by one of our users, not by us. Podu never asks for your password or payment details on a pod. If a pod pretends to be Podu, [report it](${REPORT_URL}).`;
