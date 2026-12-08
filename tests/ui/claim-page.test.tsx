import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFakeAdmins } from '../helpers/session';
import { render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ user: null as null | { id: number; login: string } }));
vi.mock('@/lib/admin/guard', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/guard')>()), isAdminUser: (await import('../helpers/session')).fakeIsAdminUser }));
vi.mock('@/lib/api/http', () => ({ sessionUser: async () => (await import('../helpers/session')).asSignedIn(h.user) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => ({ fake: true }) }));
const listMyPods = vi.fn();
vi.mock('@/lib/pods/queries', () => ({ listMyPods: (...a: unknown[]) => listMyPods(...a) }));
const podLimitInfo = vi.fn();
vi.mock('@/lib/pods/service', async (orig) => ({ ...(await orig<typeof import('@/lib/pods/service')>()), podLimitInfo: (...a: unknown[]) => podLimitInfo(...a) }));
vi.mock('@/lib/recaptcha-client', () => ({ preloadRecaptcha: vi.fn(), getV3Token: vi.fn(), renderV2: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));

import ClaimPage, { metadata } from '@/app/(dash)/claim/page';

const page = async (params: Record<string, string | string[]>) => render(await ClaimPage({ searchParams: Promise.resolve(params) }));
const nameValue = () => (screen.getByLabelText('Pod name') as HTMLInputElement).value;

beforeEach(() => {
  h.user = null;
  listMyPods.mockResolvedValue([{ name: 'old' }]);
  podLimitInfo.mockResolvedValue({ limit: 5, personal: false });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'free' }))));
  delete process.env.PRELAUNCH;
  setFakeAdmins();
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PRELAUNCH;
  setFakeAdmins();
});

describe('Claim page', () => {
  it('sets its own canonical and og:url', () => {
    expect(metadata.alternates?.canonical).toBe('/claim');
    expect((metadata.openGraph as { url?: string }).url).toBe('/claim');
    expect(metadata.title).toBe('Claim a pod');
  });

  it('signed out: sign-in first, coming back to the same claim URL (query kept, so the name survives sign-in)', async () => {
    await expect(ClaimPage({ searchParams: Promise.resolve({ name: 'Alice-Dev' }) })).rejects.toThrow('NEXT_REDIRECT /signin?callbackUrl=%2Fclaim%3Fname%3DAlice-Dev');
    await expect(ClaimPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('NEXT_REDIRECT /signin?callbackUrl=%2Fclaim');
  });

  it('prefills the name from ?name= (normalised), the first one when repeated', async () => {
    h.user = { id: 7, login: 'alice' };
    const { unmount } = await page({ name: 'Alice-Dev' });
    expect(nameValue()).toBe('alice-dev');
    unmount();
    await page({ name: ['bob', 'carol'] });
    expect(nameValue()).toBe('bob');
  });

  it('never reflects other query values', async () => {
    h.user = { id: 7, login: 'alice' };
    await page({ notice: '<b>pwned</b>', name: '<script>x</script>' });
    expect(document.body.textContent).not.toContain('pwned');
    expect(document.body.innerHTML).not.toContain('<script>');
    expect(nameValue()).toBe('scriptxscript');
  });

  it('pods left come from the server with the personal limit', async () => {
    h.user = { id: 7, login: 'alice' };
    listMyPods.mockResolvedValue([{ name: 'a' }, { name: 'b' }, { name: 'c' }]);
    podLimitInfo.mockResolvedValue({ limit: 12, personal: true });
    await page({});
    expect(screen.getByText('9 of 12 pods left')).toBeInTheDocument();
  });

  it('early access, a non-admin: Claim works and the early-access note shows', async () => {
    process.env.PRELAUNCH = '1';
    podLimitInfo.mockResolvedValue({ limit: 2, personal: false });
    h.user = { id: 7, login: 'alice' };
    await page({ name: 'alice-dev' });
    expect(screen.getByText('Early access: up to 2 pods each until 9 February 2027, then 15.')).toBeInTheDocument();
    await screen.findByText('alice-dev.podu.dev is free');
    expect(screen.getByRole('button', { name: /^Claim / })).toBeEnabled();
  });

  it('early access with a personal limit: no early-access note (their own limit applies)', async () => {
    process.env.PRELAUNCH = '1';
    podLimitInfo.mockResolvedValue({ limit: 12, personal: true });
    h.user = { id: 7, login: 'alice' };
    await page({});
    expect(screen.queryByText(/^Early access:/)).toBeNull();
  });

  it('after launch nobody sees the admin note', async () => {
    setFakeAdmins(7);
    h.user = { id: 7, login: 'alice' };
    await page({});
    expect(screen.queryByText(/As an admin/)).toBeNull();
  });

  it('the side column (steps and name rules, with the user\'s limit) comes from the server page, not the client form', async () => {
    h.user = { id: 7, login: 'alice' };
    podLimitInfo.mockResolvedValue({ limit: 12, personal: true });
    await page({});
    const aside = screen.getByRole('complementary', { name: 'How claiming works' });
    expect(aside).toHaveTextContent('Up to 12 pods per account');
    expect(aside.querySelector('a[href="https://www.podu.dev/rules"]')).not.toBeNull();
  });
});

describe('Claim side column', () => {
  it('is a server component: claim-aside.tsx has no "use client"', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(process.cwd(), 'src/app/(dash)/claim/claim-aside.tsx'), 'utf8');
    expect(src).not.toMatch(/^\s*['"]use client['"]/m);
  });
});
