import { NAME_MAX_LENGTH, NAME_MAX_REPEAT } from './constants';

export type ReservedMatch = 'exact' | 'token' | 'substring';
export type ReservedReason = 'platform' | 'technical' | 'trust' | 'brand' | 'country' | 'offensive' | 'generic';
export const REASONS: readonly ReservedReason[] = ['platform', 'technical', 'trust', 'brand', 'country', 'offensive', 'generic'];

/** Names that break or hijack DNS, mail and proxy auto-discovery. Always never-claimable, whatever the DB says. */
export const TECHNICAL_NAMES: ReadonlySet<string> = new Set([
  ...`localhost local localdomain broadcasthost wpad isatap autodiscover autoconfig lyncdiscover sip
      enterpriseregistration enterpriseenrollment msoid mta-sts openpgpkey mail smtp imap pop pop3 mx ns dns
      www ww wwww ftp ssh
      dash api`.split(/\s+/), // dash.podu.dev is Podu's app (split hosting); api is kept for a future api.podu.dev
  ...Array.from({ length: 9 }, (_, i) => `ns${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `www${i + 1}`),
]);

/**
 * Trust words that make a phishing name with a brand: glued to a brand of 4+ characters (applelogin, dhlparcel), or
 * as the hyphen token next to a brand token of any length (aws-support, ibm-login, dhl-delivery, chanel-official).
 */
export const COMBO_TRUST_WORDS: readonly string[] = [
  'login', 'signin', 'verify', 'secure', 'security', 'wallet', 'account', 'recovery', 'support', 'update', 'unlock',
  'billing', 'refund', 'bank', 'delivery', 'parcel', 'official',
];

/**
 * 'online' is a trust word only glued inside one token (chaseonline, paypalonline), never as its own hyphen token
 * (zoom-online, online-booking stay free). The one hyphen case kept: a finance brand token right before an 'online'
 * token (chase-online, lloyds-online), the classic online-banking phishing name.
 */
export const GLUED_ONLY_TRUST_WORDS: readonly string[] = ['online'];
export const FINANCE_BRANDS: readonly string[] = [
  'chase', 'wellsfargo', 'lloyds', 'bankofamerica', 'barclays', 'hsbc', 'citi', 'santander', 'revolut', 'monzo', 'paypal', 'amex',
];

/**
 * The only trust words that combine with a dev brand (docker-login, python-billing, docker-official; python-update,
 * docker-security stay free).
 */
export const DEV_COMBO_TRUST_WORDS: readonly string[] = ['login', 'signin', 'verify', 'billing', 'wallet', 'account', 'bank', 'official'];

/** Two DISTINCT hyphen tokens from this set make a phishing name (secure-bank, account-recovery). */
export const PHISHING_TRUST_WORDS: readonly string[] = [
  'login', 'signin', 'signon', 'logon', 'verify', 'verification', 'secure', 'security', 'account', 'accounts', 'recovery',
  'bank', 'banking', 'wallet', 'support', 'billing', 'unlock', 'refund',
];

/**
 * 'update' is not in the phishing set (security-update, bank-update stay free), but it still pairs with these
 * account words (update-billing, account-update) as a phishing name.
 */
export const UPDATE_TARGETS: readonly string[] = ['billing', 'account', 'accounts', 'payment', 'payments', 'wallet'];

/**
 * Words that can make a glued trust pair (banklogin, accountverify, paylogin, walletupdate). A token that is exactly
 * two of them glued is blocked when, and only when, the same two words joined by a hyphen are blocked, so
 * payaccount and securityupdate stay free like pay-account and security-update.
 */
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
