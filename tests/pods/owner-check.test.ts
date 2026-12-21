import { describe, expect, it } from 'vitest';
import { toMyPod } from '@/lib/pods/queries';

// pods.last_scan.safe_browsing is true when Google Safe Browsing matched the site.
const row = (safeBrowsing: unknown) =>
  ({
    name: 'alice',
    host: 'vercel',
    status: 'active',
    records: { '@': { CNAME: 'cname.vercel-dns.com' } },
    reservedUntil: null,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    brokenSince: null,
    lastScan: { at: '2026-11-23T07:00:00.000Z', safe_browsing: safeBrowsing, resolves: true, reaches: true },
  }) as unknown as Parameters<typeof toMyPod>[0];
const NOW = new Date('2026-11-23T10:00:00Z');

describe('toMyPod: the owner’s last check', () => {
  it('safe_browsing true (a Google match) is flagged; false is not; anything else is unknown', () => {
    expect(toMyPod(row(true), 'alice', [], NOW).lastCheck?.flagged).toBe(true);
    expect(toMyPod(row(false), 'alice', [], NOW).lastCheck?.flagged).toBe(false);
    expect(toMyPod(row('yes'), 'alice', [], NOW).lastCheck?.flagged).toBeNull();
  });
});
