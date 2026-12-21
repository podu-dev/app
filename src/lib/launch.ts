/**
 * Early-access switch. With PRELAUNCH=1 everyone can claim, with a lower default pod limit (LIMITS.earlyAccessPods);
 * email (MX), NS delegation and name requests wait for launch day (admins can test them).
 * Launch day = unset PRELAUNCH and redeploy.
 */
import { LIMITS } from '@/lib/pods/constants';

export const LAUNCH_DATE_TEXT = '9 February 2027';

/** Shown next to the pod limit during early access (claim page, My Pods) and on www. */
export const EARLY_ACCESS_NOTE = `Early access: up to ${LIMITS.earlyAccessPods} pods each until ${LAUNCH_DATE_TEXT}, then ${LIMITS.podsPerUser}.`;

/** Why email (MX) requests are closed during early access (the API answers 503 with it). */
export const MX_OPENS_TEXT = `Email (MX) requests open on ${LAUNCH_DATE_TEXT}.`;

/** Why NS delegation requests are closed during early access (the API answers 503 with it). */
export const NS_OPENS_TEXT = `NS delegation opens on ${LAUNCH_DATE_TEXT}.`;

/** Why name requests are closed during early access (the API answers 503 with it). */
export const NAMES_OPEN_TEXT = `Name requests open on ${LAUNCH_DATE_TEXT}.`;

/** The admin-only badge in the crumb bar on admin pages. */
export const EARLY_ACCESS_BADGE = 'Early access on';

/** Read on every call so a route sees the current environment. */
export function isPrelaunch(): boolean {
  return process.env.PRELAUNCH === '1';
}
