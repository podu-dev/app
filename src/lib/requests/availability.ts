import { MX_OPENS_TEXT, NAMES_OPEN_TEXT, NS_OPENS_TEXT } from '@/lib/launch';

export const BANNED_REQUESTS = "Your account can't send requests.";

export type RequestType = 'mx' | 'ns' | 'name';

const OPENS_ON_LAUNCH: Record<RequestType, string> = { mx: MX_OPENS_TEXT, ns: NS_OPENS_TEXT, name: NAMES_OPEN_TEXT };

export type RequestAvailability = { kind: 'open' } | { kind: 'prelaunch' | 'banned'; reason: string };

export function requestAvailability(o: { type: RequestType; prelaunch: boolean; admin: boolean; banned: boolean }): RequestAvailability {
  if (o.banned) return { kind: 'banned', reason: BANNED_REQUESTS };
  if (o.prelaunch && !o.admin) return { kind: 'prelaunch', reason: OPENS_ON_LAUNCH[o.type] };
  return { kind: 'open' };
}
