import { CONTACTS, SITE_ORIGIN } from './contacts';

export const SECURITY_TXT_EXPIRES = '2027-11-01T00:00:00.000Z';

export const SECURITY_TXT = [
  `# To report a pod for phishing, malware or other abuse: ${SITE_ORIGIN}/abuse`,
  `Contact: mailto:${CONTACTS.security}`,
  `Expires: ${SECURITY_TXT_EXPIRES}`,
  'Preferred-Languages: en',
  `Canonical: ${SITE_ORIGIN}/.well-known/security.txt`,
  `Policy: ${SITE_ORIGIN}/security`,
  '',
].join('\n');
