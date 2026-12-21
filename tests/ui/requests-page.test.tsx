import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ user: null as null | { id: number; login: string } }));
vi.mock('@/lib/api/http', () => ({ sessionUser: async () => h.user }));
vi.mock('@/lib/deps', () => ({ getDeps: () => ({ fake: true }) }));
const listMyPods = vi.fn();
vi.mock('@/lib/pods/queries', () => ({ listMyPods: (...a: unknown[]) => listMyPods(...a) }));
const ns = vi.fn();
const mx = vi.fn();
const names = vi.fn();
vi.mock('@/lib/requests/ns', () => ({ listMyNsRequests: (...a: unknown[]) => ns(...a) }));
vi.mock('@/lib/requests/mx', () => ({ listMyMxRequests: (...a: unknown[]) => mx(...a) }));
vi.mock('@/lib/requests/names', () => ({ listMyNameRequests: (...a: unknown[]) => names(...a) }));
const push = vi.fn();
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
  useRouter: () => ({ refresh: vi.fn(), push }),
}));

import RequestsPage from '@/app/(dash)/requests/page';

const page = async (params: Record<string, string> = {}) => render(await RequestsPage({ searchParams: Promise.resolve(params) }));

beforeEach(() => {
  h.user = { id: 1, login: 'alice' };
  listMyPods.mockResolvedValue([{ name: 'alice', status: 'active' }, { name: 'ali', status: 'reserved' }]);
  ns.mockResolvedValue([
    { podName: 'alice-docs', nameservers: ['ns1.example.com', 'ns2.example.com'], status: 'rejected', decisionNote: 'Use a CNAME for GitHub Pages instead.', createdAt: '2026-11-18T09:00:00.000Z', decidedAt: '2026-11-19T09:00:00.000Z' },
  ]);
  mx.mockResolvedValue([
    { podName: 'alice', mailServers: [{ priority: 0, host: 'x.example.com' }], provider: 'Microsoft 365', status: 'open', decisionNote: null, createdAt: '2026-11-22T09:00:00.000Z', decidedAt: null },
  ]);
  names.mockResolvedValue([{ name: 'ali', status: 'approved', decisionNote: 'Enjoy.', createdAt: '2026-11-15T09:00:00.000Z', decidedAt: '2026-11-16T09:00:00.000Z' }]);
  push.mockReset();
});

describe('Requests page', () => {
  it('signed out → sign-in, the filter kept', async () => {
    h.user = null;
    await expect(RequestsPage({ searchParams: Promise.resolve({ status: 'open' }) })).rejects.toThrow('NEXT_REDIRECT /signin?callbackUrl=%2Frequests%3Fstatus%3Dopen');
  });

  it('one table, newest first, with the kind, status word, the admin note and the next step', async () => {
    await page();
    expect(screen.getByRole('heading', { level: 1, name: 'Requests' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New request' })).toHaveAttribute('href', '/requests/new');
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[0].textContent)).toEqual(['alice.podu.dev', 'alice-docs.podu.dev', 'ali.podu.dev']);
    expect(rows[0]).toHaveTextContent('Email (MX)Microsoft 365');
    expect(rows[0]).toHaveTextContent('Waiting for review');
    expect(rows[0]).toHaveAttribute('id', 'mx-alice');
    expect(within(rows[0]).getByRole('link', { name: 'Open pod alice.podu.dev' })).toHaveAttribute('href', '/pods/alice');
    expect(rows[1]).toHaveTextContent('Nameservers (NS)2 nameservers');
    expect(rows[1]).toHaveTextContent('Rejected');
    // The reviewer's note has its own column.
    expect(within(rows[1]).getAllByRole('cell').at(-2)).toHaveTextContent(/^Use a CNAME for GitHub Pages instead\.$/);
    expect(rows[1]).toHaveTextContent('Decided 19 Nov 2026');
    // Not the user's pod (any more): no link.
    expect(within(rows[1]).queryByRole('link')).toBeNull();
    expect(within(rows[2]).getByRole('link', { name: 'Point it ali.podu.dev' })).toHaveAttribute('href', '/pods/ali');
    expect(screen.getByRole('columnheader', { name: 'Sent' })).toHaveAttribute('aria-sort', 'descending');
  });

  it('status tabs with counts in the URL; the current tab is marked; the type select keeps the tab', async () => {
    await page({ status: 'decided' });
    const tabs = within(screen.getByRole('navigation', { name: 'Filter requests by status' })).getAllByRole('link');
    expect(tabs.map((t) => [t.textContent, t.getAttribute('href'), t.getAttribute('aria-current')])).toEqual([
      ['All3 requests', '/requests', null],
      ['Waiting1 request', '/requests?status=open', null],
      ['Decided2 requests', '/requests?status=decided', 'page'],
    ]);
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(3);
    const select = screen.getByRole('combobox', { name: 'Request type' });
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.change(select, { target: { value: 'ns' } });
    expect(push).toHaveBeenCalledWith('/requests?status=decided&type=ns', { scroll: false });
  });

  it('a filter with no match says so and offers all requests', async () => {
    await page({ status: 'open', type: 'name' });
    expect(screen.getByRole('heading', { name: 'No requests match' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show all requests' })).toHaveAttribute('href', '/requests');
  });

  it('no requests at all: the empty state with New request, no table or tabs', async () => {
    ns.mockResolvedValue([]);
    mx.mockResolvedValue([]);
    names.mockResolvedValue([]);
    await page();
    expect(screen.getByRole('heading', { level: 2, name: 'No requests yet' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'New request' })).toHaveLength(1);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Filter requests by status' })).toBeNull();
  });
});
