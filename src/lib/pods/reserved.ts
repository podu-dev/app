import { NAME_MAX_LENGTH, NAME_MAX_REPEAT } from './constants';

export type ReservedMatch = 'exact' | 'token' | 'substring';
export type ReservedReason = 'platform' | 'technical' | 'trust' | 'brand' | 'country' | 'offensive' | 'generic';
export const REASONS: readonly ReservedReason[] = ['platform', 'technical', 'trust', 'brand', 'country', 'offensive', 'generic'];

export const TECHNICAL_NAMES: ReadonlySet<string> = new Set([
  ...`localhost local localdomain broadcasthost wpad isatap autodiscover autoconfig lyncdiscover sip
      enterpriseregistration enterpriseenrollment msoid mta-sts openpgpkey mail smtp imap pop pop3 mx ns dns
      www ww wwww ftp ssh
      dash api`.split(/\s+/),
  ...Array.from({ length: 9 }, (_, i) => `ns${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `www${i + 1}`),
]);

export const COMBO_TRUST_WORDS: readonly string[] = [
  'login', 'signin', 'verify', 'secure', 'security', 'wallet', 'account', 'recovery', 'support', 'update', 'unlock',
  'billing', 'refund', 'bank', 'delivery', 'parcel', 'official',
];

export const GLUED_ONLY_TRUST_WORDS: readonly string[] = ['online'];
export const FINANCE_BRANDS: readonly string[] = [
  'chase', 'wellsfargo', 'lloyds', 'bankofamerica', 'barclays', 'hsbc', 'citi', 'santander', 'revolut', 'monzo', 'paypal', 'amex',
];

export const DEV_COMBO_TRUST_WORDS: readonly string[] = ['login', 'signin', 'verify', 'billing', 'wallet', 'account', 'bank', 'official'];

export const PHISHING_TRUST_WORDS: readonly string[] = [
  'login', 'signin', 'signon', 'logon', 'verify', 'verification', 'secure', 'security', 'account', 'accounts', 'recovery',
  'bank', 'banking', 'wallet', 'support', 'billing', 'unlock', 'refund',
];

export const UPDATE_TARGETS: readonly string[] = ['billing', 'account', 'accounts', 'payment', 'payments', 'wallet'];

export const GLUED_PAIR_WORDS: readonly string[] = [...new Set([...PHISHING_TRUST_WORDS, 'update', ...UPDATE_TARGETS, 'pay'])];

export const MESSAGES = {
  format: 'Use 2–63 lowercase letters, numbers or hyphens, with no hyphen at the start or end.',
  notAllowed: "That name isn't allowed.",
  reserved: 'Reserved. Names like admin and api are kept for the platform.',
  brand: "That name isn't allowed. Pick something that doesn't look like another brand or a login page.",
  twoLetter: 'Two-letter names are available on request. Ask for it on the claim page.',
  generic: 'That name is available on request. Ask for it on the claim page.',
  tooLong: `Pod names can be up to ${NAME_MAX_LENGTH} characters. Try a shorter one.`,
  repeats: `That name has one character ${NAME_MAX_REPEAT} or more times in a row. Try a word or your project's name.`,
} as const;
