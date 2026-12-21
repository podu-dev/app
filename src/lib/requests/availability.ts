import { MX_OPENS_TEXT, NAMES_OPEN_TEXT, NS_OPENS_TEXT } from '@/lib/launch';

/** A banned account can't send requests (the request services refuse with this, or close to it). */
export const BANNED_REQUESTS = "Your account can't send requests.";

export type RequestType = 'mx' | 'ns' | 'name';

/** Why each request type is closed during early access (PRELAUNCH=1): all of them open on launch day. */
const OPENS_ON_LAUNCH: Record<RequestType, string> = { mx: MX_OPENS_TEXT, ns: NS_OPENS_TEXT, name: NAMES_OPEN_TEXT };

/**
 * Whether the signed-in user can send this type of request now, for the UI (the APIs enforce the same rules on their
 * own): never a banned account; during early access only admins (as a test). Each closed
 * state carries the reason shown.
 */
export type RequestAvailability = { kind: 'open' } | { kind: 'prelaunch' | 'banned'; reason: string };

export function requestAvailability(o: { type: RequestType; prelaunch: boolean; admin: boolean; banned: boolean }): RequestAvailability {
  if (o.banned) return { kind: 'banned', reason: BANNED_REQUESTS };
  if (o.prelaunch && !o.admin) return { kind: 'prelaunch', reason: OPENS_ON_LAUNCH[o.type] };
  return { kind: 'open' };
}
