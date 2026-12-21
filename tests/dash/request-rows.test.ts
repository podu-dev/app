import { describe, expect, it } from 'vitest';
import { filterRequests, parseRequestFilter, requestRows, requestsHref, statusCounts } from '@/app/(dash)/requests/request-rows';
import type { MyMxRequest } from '@/lib/requests/mx';
import type { MyNameRequest } from '@/lib/requests/names';
import type { MyNsRequest } from '@/lib/requests/ns';

const ns: MyNsRequest[] = [
  { podName: 'alice-docs', nameservers: ['ns1.example.com', 'ns2.example.com'], status: 'rejected', decisionNote: 'Use a CNAME for GitHub Pages instead.', createdAt: '2026-11-18T09:00:00.000Z', decidedAt: '2026-11-19T09:00:00.000Z' },
];
const mx: MyMxRequest[] = [
  { podName: 'alice', mailServers: [{ priority: 0, host: 'alice.mail.protection.outlook.com' }], provider: 'Microsoft 365', status: 'open', decisionNote: null, createdAt: '2026-11-22T09:00:00.000Z', decidedAt: null },
];
const names: MyNameRequest[] = [
  { name: 'ali', status: 'approved', decisionNote: null, createdAt: '2026-11-15T09:00:00.000Z', decidedAt: '2026-11-16T09:00:00.000Z' },
  { name: 'ab', status: 'open', decisionNote: null, createdAt: '2026-11-22T09:00:00.000Z', decidedAt: null },
];
const mine = new Map([['alice', { status: 'active' }], ['alice-docs', { status: 'active' }], ['ali', { status: 'reserved' }]]);

describe('Requests rows', () => {
  it('merges NS, MX and name requests, newest first (ties keep MX, NS, name order)', () => {
    const rows = requestRows(ns, mx, names, mine);
    expect(rows.map((r) => `${r.kind}:${r.name}`)).toEqual(['mx:alice', 'name:ab', 'ns:alice-docs', 'name:ali']);
  });

  it('each row: detail, dates, the admin note as written, an anchor only while open, and the next step', () => {
    const [m, ab, n, ali] = requestRows(ns, mx, names, mine);
    expect(m).toMatchObject({ detail: 'Microsoft 365', sent: '22 Nov 2026', decided: null, anchor: 'mx-alice', note: null, action: { href: '/pods/alice', label: 'Open pod' } });
    expect(n).toMatchObject({ detail: '2 nameservers', decided: '19 Nov 2026', anchor: null, note: 'Use a CNAME for GitHub Pages instead.', status: 'rejected' });
    expect(ali).toMatchObject({ detail: null, status: 'approved', action: { href: '/pods/ali', label: 'Point it' } });
    // An open name request has no pod yet; a released pod gets no link.
    expect(ab.action).toBeNull();
    expect(requestRows(ns, mx, names, new Map())[0].action).toBeNull();
  });

  it('an approved name whose pod is pointed already says "Open pod", not "Point it"', () => {
    const pointed = new Map([...mine, ['ali', { status: 'active' }]]);
    expect(requestRows(ns, mx, names, pointed).find((r) => r.name === 'ali')!.action).toEqual({ href: '/pods/ali', label: 'Open pod' });
    const takenDown = new Map([...mine, ['ali', { status: 'suspended' }]]);
    expect(requestRows(ns, mx, names, takenDown).find((r) => r.name === 'ali')!.action).toEqual({ href: '/pods/ali', label: 'Open pod' });
  });

  it('filters by status tab and type; counts follow the chosen type', () => {
    const rows = requestRows(ns, mx, names, mine);
    expect(filterRequests(rows, { status: 'open', kind: 'all' }).map((r) => r.name)).toEqual(['alice', 'ab']);
    expect(filterRequests(rows, { status: 'decided', kind: 'all' }).map((r) => r.name)).toEqual(['alice-docs', 'ali']);
    expect(filterRequests(rows, { status: 'all', kind: 'name' }).map((r) => r.name)).toEqual(['ab', 'ali']);
    expect(filterRequests(rows, { status: 'open', kind: 'ns' })).toEqual([]);
    expect(statusCounts(rows, 'all')).toEqual({ all: 4, open: 2, decided: 2 });
    expect(statusCounts(rows, 'mx')).toEqual({ all: 1, open: 1, decided: 0 });
  });

  it('reads the filter from the URL, ignoring anything unknown; builds URLs without the defaults', () => {
    expect(parseRequestFilter({})).toEqual({ status: 'all', kind: 'all' });
    expect(parseRequestFilter({ status: 'open', type: ['mx', 'ns'] })).toEqual({ status: 'open', kind: 'mx' });
    expect(parseRequestFilter({ status: '<x>', type: 'dns' })).toEqual({ status: 'all', kind: 'all' });
    expect(requestsHref({ status: 'all', kind: 'all' })).toBe('/requests');
    expect(requestsHref({ status: 'decided', kind: 'name' })).toBe('/requests?status=decided&type=name');
  });
});
