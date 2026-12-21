import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

// The result panels load on send (next/dynamic). When their chunk fails to load after a successful POST (a network
// drop, a new deploy), the user must still learn the outcome, never see Next's "Application error".

const rc = vi.hoisted(() => ({
  preloadRecaptcha: vi.fn(),
  getV3Token: vi.fn(async () => 'v3tok'),
  renderV2: vi.fn(async () => 'v2tok'),
}));
vi.mock('@/lib/recaptcha-client', () => rc);
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
// The import of each panel's chunk rejects, as a ChunkLoadError would.
vi.mock('@/app/(dash)/claim/done-panel', () => {
  throw new Error('ChunkLoadError: Loading chunk done-panel failed.');
});
vi.mock('@/app/(dash)/claim/requested-panel', () => {
  throw new Error('ChunkLoadError: Loading chunk requested-panel failed.');
});

import { ClaimForm, type ClaimFormProps } from '@/app/(dash)/claim/claim-form';

const OPEN: ClaimFormProps = {
  initialName: '',
  availability: { kind: 'open' },
  nameRequestClosed: null,
  earlyAccessNote: null,
  podsLeft: 4,
  limit: 5,
  siteUrl: 'https://www.podu.dev',
  aside: <p>aside</p>,
};
const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

let check: unknown;
let post: { url: string; body: unknown };

beforeEach(() => {
  router.refresh.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/claim/check') return reply(check);
      if (url === post.url && init?.method === 'POST') return reply(post.body, 201);
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('ClaimForm: the result panel chunk fails to load', () => {
  it('a claim shows the small "is yours" fallback, focused, with links to the pod and My Pods', async () => {
    check = { status: 'free' };
    post = { url: '/api/pods', body: { status: 'reserved', pod: { name: 'alice-dev', reservedUntil: null } } };
    render(<ClaimForm {...OPEN} initialName="alice-dev" />);
    await screen.findByText('alice-dev.podu.dev is free');
    fireEvent.click(screen.getByRole('button', { name: /^Claim / }));

    const heading = await screen.findByRole('heading', { level: 1, name: 'alice-dev.podu.dev is yours' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText('Point it within 14 days. Open it from My Pods.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Point it now' })).toHaveAttribute('href', '/pods/alice-dev');
    expect(screen.getByRole('link', { name: 'Go to My Pods' })).toHaveAttribute('href', '/pods');
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it('a name request shows the small "Request sent" fallback, focused, with a link to the requests', async () => {
    check = { status: 'request', message: 'Two-letter names are available on request.' };
    post = { url: '/api/name-requests', body: { ok: true } };
    render(<ClaimForm {...OPEN} initialName="ai" />);
    await screen.findByText('Available on request.');
    fireEvent.change(screen.getByLabelText('Why do you need this name?'), { target: { value: 'My initials, for my portfolio site' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));

    const heading = await screen.findByRole('heading', { level: 1, name: 'Request sent' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole('link', { name: 'See my requests' })).toHaveAttribute('href', '/requests');
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('/claim error boundary (the second net)', () => {
  it('says something went wrong without the error text, points to My Pods, and Try again refreshes and retries', async () => {
    const { default: ClaimError } = await import('@/app/(dash)/claim/error');
    const reset = vi.fn();
    const error = Object.assign(new Error('ChunkLoadError: Loading chunk 123 failed.'), { digest: 'abc' });
    render(<ClaimError error={error} reset={reset} />);
    expect(screen.getByRole('alert')).toHaveTextContent('If you just claimed a name, check My Pods.');
    expect(screen.getByRole('heading', { level: 1, name: 'Something went wrong on this page.' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ChunkLoadError');
    expect(screen.getByRole('link', { name: 'My Pods' })).toHaveAttribute('href', '/pods');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(router.refresh).toHaveBeenCalled();
    expect(reset).toHaveBeenCalled();
  });
});
