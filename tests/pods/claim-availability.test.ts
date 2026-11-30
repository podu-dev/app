import { describe, expect, it } from 'vitest';
import { claimAvailability } from '@/lib/pods/claim-availability';

describe('claimAvailability', () => {
  it('open with room left (the limit already carries early access)', () => {
    expect(claimAvailability({ used: 1, limit: 2 })).toEqual({ kind: 'open' });
    expect(claimAvailability({ used: 2, limit: 5 })).toEqual({ kind: 'open' });
  });
  it('full at or over the limit, with the API limit message', () => {
    expect(claimAvailability({ used: 2, limit: 2 })).toEqual({ kind: 'full', reason: "You've used all 2 pods. Delete one to claim another." });
    expect(claimAvailability({ used: 3, limit: 2 })).toMatchObject({ kind: 'full' });
    expect(claimAvailability({ used: 0, limit: 0 })).toEqual({ kind: 'full', reason: "Your account can't claim pods right now. Contact support@podu.dev." });
  });
});
