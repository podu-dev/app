/**
 * How long Podu keeps data. The cron prune (src/lib/cron/prune.ts) enforces these, and the Privacy
 * Policy, Terms and FAQ state them (tests/content/policy-facts.test.ts ties the texts to these numbers). No imports, so
 * public texts and plain-Node scripts can use it.
 */

/** IP-keyed rate-limit rows (HMACs, never raw IPs). */
export const RATE_LIMIT_HOURS = 48;
/** Audit log (scan outcomes included), closed abuse reports, decided NS / MX / name requests, and Podu Desk outbox rows after they were sent or given up. */
export const KEEP_DAYS = 30;
/** An account with no pods, no open request and no ban is deleted this many months after its last sign-in. */
export const USER_IDLE_MONTHS = 12;
/** Monthly AI page check spend rows (ai_usage) are kept this many months. */
export const AI_USAGE_MONTHS = 13;
/** Nightly backup copies kept (the last N daily copies). */
export const BACKUP_DAYS = 14;
