import { describe, expect, it } from 'vitest';
import { applyListQuery, listQueryString, parseListQuery, type ListQuery } from '@/app/(dash)/pods/list-state';
import { agoText, toSummary, type PodSummary } from '@/app/(dash)/pods/pod-summary';
import { daysLeftShort } from '@/lib/pods/lifecycle';
import type { MyPod } from '@/lib/pods/queries';

const NOW = new Date('2026-11-23T12:00:00.000Z');
const DAY = 86_400_000;

const myPod = (over: Partial<MyPod> = {}): MyPod => ({
  name: 'alice',
  host: 'vercel',
  status: 'active',
  state: { key: 'live', label: 'Live', tone: 'ok' },
  records: { '@': { CNAME: 'alice-portfolio.vercel.app' }, _discord: { TXT: ['dh=abc'] } },
  txt: [],
  reservedUntil: null,
  createdAt: '2026-11-12T09:00:00.000Z',
  brokenSince: null,
  dnsError: null,
  sharedTxt: [],
  lastCheck: null,
  ...over,
});

const sum = (name: string, key: PodSummary['state']['key'], created: number, daysLeft?: number): PodSummary => ({
  name,
  state: { key, label: key, tone: 'info', ...(daysLeft === undefined ? {} : { daysLeft }) },
  createdAt: new Date(NOW.getTime() - created * DAY).toISOString(),
  claimed: '',
  pointsAt: null,
  reserveBy: null,
  records: '',
  lastCheck: null,
});

describe('daysLeftShort', () => {
  it.each([
    [13, '13 days left'],
    [1, 'less than a day left'],
    [0, 'last day'],
  ])('%i → %s', (n, text) => expect(daysLeftShort(n)).toBe(text));
});

describe('agoText', () => {
  it.each([
    [20_000, 'just now'],
    [4 * 60_000, '4 min ago'],
    [3 * 3_600_000, '3 h ago'],
    [DAY, '1 day ago'],
    [5 * DAY, '5 days ago'],
  ])('%i ms ago → %s', (ms, text) => expect(agoText(new Date(NOW.getTime() - ms).toISOString(), NOW)).toBe(text));
  it('a time in the future (clock skew) reads as just now', () => {
    expect(agoText(new Date(NOW.getTime() + 60_000).toISOString(), NOW)).toBe('just now');
  });
});

describe('toSummary', () => {
  it('a live CNAME pod: where it points, host, records counted, claimed date, last check', () => {
    const s = toSummary(myPod({ lastCheck: { at: new Date(NOW.getTime() - 4 * 60_000).toISOString(), reaches: true } }), NOW);
    expect(s).toMatchObject({
      name: 'alice',
      pointsAt: { type: 'CNAME', value: 'alice-portfolio.vercel.app', host: 'Vercel' },
      records: '1 CNAME · 1 TXT',
      claimed: '12 Nov 2026',
      lastCheck: { ago: '4 min ago', result: 'Reachable' },
      reserveBy: null,
    });
  });
  it('an A pod lists its addresses; an unreachable check says so; an old scan without reach says checked', () => {
    const a = toSummary(myPod({ host: 'server', records: { '@': { A: ['203.0.113.5', '203.0.113.6'] } }, lastCheck: { at: NOW.toISOString(), reaches: false } }), NOW);
    expect(a.pointsAt).toEqual({ type: 'A', value: '203.0.113.5, 203.0.113.6', host: 'Your own server' });
    expect(a.records).toBe('2 A');
    expect(a.lastCheck).toEqual({ ago: 'just now', result: 'Not reaching' });
    expect(toSummary(myPod({ lastCheck: { at: NOW.toISOString(), reaches: null } }), NOW).lastCheck).toEqual({ ago: 'just now', result: 'Checked' });
  });
  it('a reserved pod: not pointed, no records, the date it must be pointed by', () => {
    const s = toSummary(
      myPod({ host: null, status: 'reserved', records: {}, reservedUntil: '2026-12-06T12:00:00.000Z', state: { key: 'reserved', label: 'Reserved · not pointed yet', tone: 'muted', daysLeft: 13 } }),
      NOW,
    );
    expect(s).toMatchObject({ pointsAt: null, records: 'None yet', reserveBy: '6 Dec 2026', lastCheck: null });
  });
  it('a pod on another host says so', () => {
    const s = toSummary(myPod({ host: 'other', records: { '@': { CNAME: 'my.example.com' } } }), NOW);
    expect(s.pointsAt).toEqual({ type: 'CNAME', value: 'my.example.com', host: 'Other host' });
  });
  it('a pod on its own nameservers', () => {
    const s = toSummary(myPod({ host: 'ns', records: { '@': { NS: ['ns1.example.net', 'ns2.example.net'] } } }), NOW);
    expect(s.pointsAt).toEqual({ type: 'NS', value: 'ns1.example.net, ns2.example.net', host: 'Own nameservers' });
  });
  it('never carries the raw records or dns error to the client list', () => {
    const s = toSummary(myPod({ dnsError: 'secret' }), NOW);
    expect(JSON.stringify(s)).not.toContain('secret');
    expect(Object.keys(s).sort()).toEqual(['claimed', 'createdAt', 'lastCheck', 'name', 'pointsAt', 'records', 'reserveBy', 'state']);
  });
});

describe('parseListQuery / listQueryString', () => {
  it('defaults: everything, needs action first', () => {
    expect(parseListQuery({})).toEqual({ q: '', status: 'all', sort: 'action' });
    expect(listQueryString({ q: '', status: 'all', sort: 'action' })).toBe('');
  });
  it('reads known values and ignores unknown ones; the search is normalised like a pod name', () => {
    expect(parseListQuery({ q: ' Alice_Blog ', status: 'reserved', sort: 'newest' })).toEqual({ q: 'aliceblog', status: 'reserved', sort: 'newest' });
    expect(parseListQuery({ status: 'evil', sort: 'drop table' })).toEqual({ q: '', status: 'all', sort: 'action' });
    expect(parseListQuery({ q: ['a', 'b'] })).toMatchObject({ q: 'a' });
    expect(parseListQuery({ q: 'x'.repeat(200) }).q).toHaveLength(63);
  });
  it('round-trips through the URL, leaving defaults out', () => {
    const q: ListQuery = { q: 'blog', status: 'live', sort: 'name' };
    const s = listQueryString(q);
    expect(s).toBe('q=blog&status=live&sort=name');
    expect(parseListQuery(Object.fromEntries(new URLSearchParams(s)))).toEqual(q);
    expect(listQueryString({ q: '', status: 'needs-attention', sort: 'action' })).toBe('status=needs-attention');
  });
});

describe('applyListQuery', () => {
  const pods = [
    sum('zeta', 'live', 1),
    sum('alpha', 'reserved', 5, 9),
    sum('beta', 'reserved', 3, 2),
    sum('gamma', 'needs-attention', 10),
    sum('delta', 'not-reaching', 2),
    sum('eps', 'suspended', 20),
    sum('blog', 'setting-up', 4),
  ];
  const names = (q: Partial<ListQuery>) => applyListQuery(pods, { q: '', status: 'all', sort: 'action', ...q }).map((p) => p.name);

  it('needs action first: needs attention, then reserved by fewest days left, then not reaching, setting up, live, taken down', () => {
    expect(names({})).toEqual(['gamma', 'beta', 'alpha', 'delta', 'blog', 'zeta', 'eps']);
  });
  it('sorts by name, newest and oldest', () => {
    expect(names({ sort: 'name' })).toEqual(['alpha', 'beta', 'blog', 'delta', 'eps', 'gamma', 'zeta']);
    expect(names({ sort: 'newest' })).toEqual(['zeta', 'delta', 'beta', 'blog', 'alpha', 'gamma', 'eps']);
    expect(names({ sort: 'oldest' })).toEqual(['eps', 'gamma', 'alpha', 'blog', 'beta', 'delta', 'zeta']);
  });
  it('filters by status and searches by name together', () => {
    expect(names({ status: 'reserved' })).toEqual(['beta', 'alpha']);
    expect(names({ status: 'suspended' })).toEqual(['eps']);
    expect(names({ q: 'b' })).toEqual(['beta', 'blog']);
    expect(names({ q: 'b', status: 'setting-up' })).toEqual(['blog']);
    expect(names({ q: 'nothing' })).toEqual([]);
  });
  it('does not change the input array', () => {
    const before = pods.map((p) => p.name);
    applyListQuery(pods, { q: '', status: 'all', sort: 'name' });
    expect(pods.map((p) => p.name)).toEqual(before);
  });
});
