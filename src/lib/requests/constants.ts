/**
 * Plain request limits with no server imports, so the public pages (Rules, FAQ) can show the numbers the request
 * services enforce.
 */

/** The reason on an NS, email (MX) or name request: this many characters, trimmed. */
export const REQUEST_REASON_MIN = 10;
export const REQUEST_REASON_MAX = 500;

/** At most this many open name requests per user. */
export const MAX_OPEN_NAME_REQUESTS = 3;

/**
 * The preset an admin picks to refuse an NS or email request. Requests are approved unless the pod name is tied to a
 * well-known brand or trademark, so this is the one ground a person refuses on. The note is stored
 * on the request and sent to the owner as is, so the mail uses the same words.
 */
export const BRAND_REFUSAL = {
  label: 'Name tied to a brand or trademark',
  note: 'Name tied to a brand or trademark. We approve email and nameserver requests unless the pod name is tied to a well-known brand or trademark. See https://www.podu.dev/rules#requests',
} as const;

/** Preset reasons offered in the admin refuse dialog of NS and email requests. Free text is still allowed. */
export const REQUEST_REFUSAL_PRESETS: readonly { label: string; value: string }[] = [{ label: BRAND_REFUSAL.label, value: BRAND_REFUSAL.note }];
