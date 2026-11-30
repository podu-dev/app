import { LIMITS } from '@/lib/pods/constants';

export const LAUNCH_DATE_TEXT = '9 February 2027';

export const EARLY_ACCESS_NOTE = `Early access: up to ${LIMITS.earlyAccessPods} pods each until ${LAUNCH_DATE_TEXT}, then ${LIMITS.podsPerUser}.`;

export const MX_OPENS_TEXT = `Email (MX) requests open on ${LAUNCH_DATE_TEXT}.`;

export const NS_OPENS_TEXT = `NS delegation opens on ${LAUNCH_DATE_TEXT}.`;

export const NAMES_OPEN_TEXT = `Name requests open on ${LAUNCH_DATE_TEXT}.`;

export const EARLY_ACCESS_BADGE = 'Early access on';

export function isPrelaunch(): boolean {
  return process.env.PRELAUNCH === '1';
}
