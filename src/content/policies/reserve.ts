import { RESERVE_DAYS } from '../../lib/pods/constants';

/**
 * The pointing rule for new pods: a claim takes only the name, the pod is the
 * claimer's at once, and a pod not pointed within RESERVE_DAYS is released. The reminder days are REMINDER_DAYS in
 * src/lib/cron/reserve.ts (a server module, so not imported here); tests/content/reserve-rule.test.ts keeps them in step.
 * Plain Node loads this file too: relative imports only.
 */
export const REMINDER_TEXT = 'We email you when 7 days are left and again when 1 day is left.';

/** The short form used in headings and summaries. */
export const POINT_RULE = `Point it within ${RESERVE_DAYS} days or it’s released.`;
