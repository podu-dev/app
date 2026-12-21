import { limitMessage } from './service';

/**
 * Whether the signed-in user can claim right now, for the UI (the API enforces the same rules on its own). Only the
 * pod limit decides; during early access the limit itself is lower (effectivePodLimit). A closed state carries the
 * reason shown.
 */
export type ClaimAvailability = { kind: 'open' } | { kind: 'full'; reason: string };

export function claimAvailability(o: { used: number; limit: number }): ClaimAvailability {
  if (o.used >= o.limit) return { kind: 'full', reason: limitMessage(o.limit) };
  return { kind: 'open' };
}
