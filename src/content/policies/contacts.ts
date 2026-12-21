/**
 * Who runs Podu and how to reach us. Never a personal name. The office address is
 * published for GDPR Art. 13(1)(a) controller contact details.
 */
export const OPERATOR = {
  name: 'Instructorium',
  place: 'Dhaka, Bangladesh',
  address: 'Suite 501, Level 4, Mahabub Plaza, Indira Road, Farmgate C/A, Tejgaon, Dhaka-1215, Bangladesh',
} as const;

export const CONTACTS = {
  legal: 'legal@podu.dev',
  privacy: 'privacy@podu.dev',
  abuse: 'abuse@podu.dev',
  security: 'security@podu.dev',
  support: 'support@podu.dev',
} as const;

export type ContactId = keyof typeof CONTACTS;

/** An inline mailto link in the policy markup, e.g. `[privacy@podu.dev](mailto:privacy@podu.dev)`. */
export const mail = (id: ContactId): string => `[${CONTACTS[id]}](mailto:${CONTACTS[id]})`;

/** The date every policy was last changed. */
export const POLICIES_UPDATED = '2026-12-21';

export const APP_REPO_URL = 'https://github.com/podu-dev/app';
export const CC_BY_URL = 'https://creativecommons.org/licenses/by/4.0/';

/** The dashboard, where people sign in, claim and manage pods, and report a pod. Content links to it absolutely (www renders it). */
export const DASH_ORIGIN = 'https://dash.podu.dev';
/** The public report form on the dashboard (no sign-in). */
export const REPORT_URL = `${DASH_ORIGIN}/report`;

/** The site's canonical origin. Same value as SITE_URL in src/lib/seo.ts (kept here so plain Node can load it). */
export const SITE_ORIGIN = 'https://www.podu.dev';
