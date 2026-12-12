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

export const mail = (id: ContactId): string => `[${CONTACTS[id]}](mailto:${CONTACTS[id]})`;

export const POLICIES_UPDATED = '2026-12-11';

export const APP_REPO_URL = 'https://github.com/podu-dev/app';
export const CC_BY_URL = 'https://creativecommons.org/licenses/by/4.0/';

export const DASH_ORIGIN = 'https://dash.podu.dev';
export const REPORT_URL = `${DASH_ORIGIN}/report`;

export const SITE_ORIGIN = 'https://www.podu.dev';
