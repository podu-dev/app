import { abuse } from './abuse';
import { acceptableUse } from './acceptable-use';
import { privacy } from './privacy';
import { security } from './security';
import { terms } from './terms';
import type { Policy } from './types';

export { CONTACTS, OPERATOR, POLICIES_UPDATED, APP_REPO_URL, CC_BY_URL, DASH_ORIGIN, REPORT_URL } from './contacts';
export type { Policy, PolicyBlock, PolicySection, PolicySlug } from './types';
export { abuse, acceptableUse, privacy, security, terms };

/** Every policy, in the order the site lists them. */
export const POLICIES: readonly Policy[] = [terms, privacy, acceptableUse, abuse, security];
