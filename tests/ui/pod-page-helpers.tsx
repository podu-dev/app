/**
 * Fixtures for the pod page tests: a MyPod, the PodDetail the page loads for it, and a render of the whole page view.
 * Each test file mocks next/navigation itself (vi.mock is per file).
 */
import { render, screen, within } from '@testing-library/react';
import { podState } from '@/lib/pods/lifecycle';
import type { PodDetail } from '@/lib/pods/detail';
import type { MyPod } from '@/lib/pods/queries';
import type { RequestAvailability } from '@/lib/requests/availability';
import { recordRowsOf } from '@/lib/pods/record-rows';
import { txtRows } from '@/lib/pods/txt-presets';
import { PodDetailView } from '@/app/(dash)/pods/[name]/_components/pod-detail';

export const NOW = new Date('2026-11-23T10:00:00.000Z');
const DAY = 86_400_000;

export const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

/** A pod as its owner sees it; `state` follows status, dns error and reservedUntil unless given. */
export function pod(over: Partial<MyPod> & { rawDnsError?: string | null } = {}): MyPod {
  const { rawDnsError = null, ...rest } = over;
  const status = rest.status ?? 'active';
  const reservedUntil = rest.reservedUntil ?? (status === 'reserved' ? new Date(NOW.getTime() + 13 * DAY).toISOString() : null);
  const host = 'host' in rest ? (rest.host ?? null) : status === 'reserved' ? null : 'vercel';
  const records = rest.records ?? (status === 'reserved' ? {} : { '@': { CNAME: 'cname.vercel-dns.com' }, _discord: { TXT: ['dh=0abc'] } });
  const lastScan = rest.lastCheck ? { at: rest.lastCheck.at, safe_browsing: false, resolves: rest.lastCheck.resolves ?? true, reaches: rest.lastCheck.reaches ?? undefined } : null;
  const base = {
    name: 'alice',
    host,
    status,
    records,
    reservedUntil,
    createdAt: '2026-11-01T10:00:00.000Z',
    brokenSince: null,
    dnsError: status === 'broken' ? "Your host isn't answering yet." : null,
    sharedTxt: [],
    lastCheck: null,
    ...rest,
  } as Omit<MyPod, 'state' | 'txt'> & Partial<MyPod>;
  return {
    ...base,
    state: rest.state ?? podState({ status, dnsError: rawDnsError, lastScan: lastScan as never, reservedUntil }, NOW),
    txt: rest.txt ?? txtRows(records, 'alice'),
  } as MyPod;
}

/** The page's data for `p`; every record live in DNS unless `records` says otherwise. */
export function detailOf(p: MyPod, over: Partial<PodDetail> = {}): PodDetail {
  return {
    pod: p,
    records: p.status === 'suspended' ? [] : recordRowsOf(p.name, p.records).map((r) => ({ ...r, sync: { kind: 'live' as const } })),
    ttlSeconds: 300,
    mx: [],
    ns: [],
    activity: [],
    publicPod: null,
    publicRecord: null,
    owner: { provider: 'github', login: p.name },
    githubLogin: 'alice',
    ddns: { enabled: false, createdAt: null, lastUsedAt: null },
    ...over,
  };
}

/** Email (MX) and NS requests open (launched, not banned): what most pod page tests need. */
export const OPEN_REQUESTS: { mx: RequestAvailability; ns: RequestAvailability } = { mx: { kind: 'open' }, ns: { kind: 'open' } };

export function renderPod(p: MyPod, over: Partial<PodDetail> = {}, login = 'alice') {
  return render(<PodDetailView detail={detailOf(p, over)} login={login} now={NOW} siteUrl="https://www.podu.dev" availability={OPEN_REQUESTS} />);
}

/** A section card by its id (overview, point, records, email, nameservers, verification, activity, public, danger). */
export const section = (id: string) => document.getElementById(id)!;
/** The Point it form's target input. */
export const targetInput = () => within(screen.getByRole('form', { name: /^Point / })).getByRole('textbox') as HTMLInputElement;
