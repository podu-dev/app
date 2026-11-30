import { limitMessage } from './service';

export type ClaimAvailability = { kind: 'open' } | { kind: 'full'; reason: string };

export function claimAvailability(o: { used: number; limit: number }): ClaimAvailability {
  if (o.used >= o.limit) return { kind: 'full', reason: limitMessage(o.limit) };
  return { kind: 'open' };
}
