import { describe, expect, it } from 'vitest';
import { decisionUrl, openCounts, queueItems, queueView, toItems } from '@/lib/admin/queue';
import type { AdminMxRequest } from '@/lib/admin/mx-requests';
import type { AdminNameRequest, AdminNsRequest } from '@/lib/admin/requests';

const base = { reason: 'r', decidedBy: null, decisionNote: null, decidedAt: null, status: 'open' as const };
const ns = (id: number, createdAt: string, over: Partial<AdminNsRequest> = {}): AdminNsRequest => ({
  ...base, id, createdAt, podName: `ns${id}`, podStatus: 'active', owner: 'o', ownerId: 1, accountAgeDays: 400, nameservers: [], ...over,
});
const mx = (id: number, createdAt: string, over: Partial<AdminMxRequest> = {}): AdminMxRequest => ({
  ...base, id, createdAt, podName: `mx${id}`, podStatus: 'active', podTarget: [], podOnA: true, owner: 'o', ownerId: 1, accountAgeDays: 400, mailServers: [], provider: 'Zoho', ...over,
});
const nm = (id: number, createdAt: string, over: Partial<AdminNameRequest> = {}): AdminNameRequest => ({
  ...base, id, createdAt, name: `name${id}`, requester: 'q', requesterId: 2, accountAgeDays: 400, banned: false, podsUsed: 1, podLimit: 5, host: null, records: null, ...over,
});

const T = (h: number) => new Date(Date.UTC(2027, 2, 1, h)).toISOString();

describe('queue merge', () => {
  const items = toItems(
    [ns(1, T(5)), ns(2, T(1), { status: 'approved', decidedAt: T(9) })],
    [mx(1, T(3)), mx(2, T(3))],
    [nm(1, T(4)), nm(2, T(2), { status: 'rejected', decidedAt: T(7) })],
  );

  it('one item per request with its kind, pod or name, and requester', () => {
    expect(items.map((i) => [i.key, i.kind, i.pod, i.requester])).toEqual([
      ['ns-1', 'ns', 'ns1', 'o'], ['ns-2', 'ns', 'ns2', 'o'], ['mx-1', 'mx', 'mx1', 'o'], ['mx-2', 'mx', 'mx2', 'o'], ['name-1', 'name', 'name1', 'q'], ['name-2', 'name', 'name2', 'q'],
    ]);
  });

  it('open views: oldest first, ties by kind then id; filtered by kind', () => {
    expect(queueItems(items, 'all').map((i) => i.key)).toEqual(['mx-1', 'mx-2', 'name-1', 'ns-1']);
    expect(queueItems(items, 'mx').map((i) => i.key)).toEqual(['mx-1', 'mx-2']);
    expect(queueItems(items, 'ns').map((i) => i.key)).toEqual(['ns-1']);
    expect(queueItems(items, 'name').map((i) => i.key)).toEqual(['name-1']);
  });

  it('decided: newest decision first', () => {
    expect(queueItems(items, 'decided').map((i) => i.key)).toEqual(['ns-2', 'name-2']);
  });

  it('open counts per kind', () => {
    expect(openCounts(items)).toEqual({ all: 4, ns: 1, mx: 2, name: 1 });
  });

  it('view from ?type= and the decision API paths', () => {
    expect(queueView('mx')).toBe('mx');
    expect(queueView('decided')).toBe('decided');
    expect(queueView('names')).toBe('all');
    expect(queueView(undefined)).toBe('all');
    expect(decisionUrl('ns', 3, 'approve')).toBe('/api/admin/ns-requests/3/approve');
    expect(decisionUrl('mx', 4, 'reject')).toBe('/api/admin/mx-requests/4/reject');
    expect(decisionUrl('name', 5, 'approve')).toBe('/api/admin/name-requests/5/approve');
  });
});
