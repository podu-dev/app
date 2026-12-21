import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const rc = vi.hoisted(() => ({
  preloadRecaptcha: vi.fn(),
  getV3Token: vi.fn(async () => 'v3tok'),
  renderV2: vi.fn(async () => 'v2tok'),
}));
vi.mock('@/lib/recaptcha-client', () => rc);
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { ClaimForm, type ClaimFormProps } from '@/app/(dash)/claim/claim-form';
import { ClaimAside } from '@/app/(dash)/claim/claim-aside';

type FormProps = Omit<ClaimFormProps, 'aside'>;
const OPEN: FormProps = { initialName: 'ai', availability: { kind: 'open' }, nameRequestClosed: null, earlyAccessNote: null, podsLeft: 5, limit: 5, siteUrl: 'https://www.podu.dev' };
// The page passes the server-rendered side column in; render it the same way here.
const form = (over: Partial<FormProps> = {}) => {
  const p = { ...OPEN, ...over };
  return render(<ClaimForm {...p} aside={<ClaimAside limit={p.limit} siteUrl={p.siteUrl} />} />);
};
const REASON = 'My initials, for my portfolio site';
const REQUEST_MSG = 'Two-letter names are available on request. Ask for it from My Pods.';
const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

let fetchMock: ReturnType<typeof vi.fn>;
let checkReply: Record<string, unknown>;
let posts: Array<() => Promise<Response>>;

beforeEach(() => {
  checkReply = { status: 'request', message: REQUEST_MSG };
  posts = [];
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/claim/check') return reply(checkReply);
    if (url === '/api/name-requests' && init?.method === 'POST') {
      const next = posts.shift();
      if (!next) throw new Error('unexpected POST');
      return next();
    }
    throw new Error(`unexpected fetch ${url} ${init?.method ?? 'GET'}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  rc.getV3Token.mockClear();
  rc.renderV2.mockReset().mockResolvedValue('v2tok');
  router.refresh.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

const sendButton = () => screen.getByRole('button', { name: 'Send request' });
const reasonBox = () => screen.getByLabelText('Why do you need this name?');
const requestPosts = () => fetchMock.mock.calls.filter(([u, i]) => u === '/api/name-requests' && (i as RequestInit | undefined)?.method === 'POST');
const postBody = (n: number) => JSON.parse(String((requestPosts()[n][1] as RequestInit).body)) as Record<string, unknown>;

async function fillValid() {
  await screen.findByText('Available on request.');
  fireEvent.change(reasonBox(), { target: { value: REASON } });
}

describe('ClaimForm: a request-only name becomes "Ask for this name"', () => {
  it('during early access a non-admin cannot send a name request (the API answers 503); the reason is shown', async () => {
    form({ nameRequestClosed: 'Name requests open on 9 February 2027.' });
    await fillValid();
    expect(sendButton()).toBeDisabled();
    expect(document.getElementById(sendButton().getAttribute('aria-describedby')!)).toHaveTextContent('Name requests open on 9 February 2027.');
  });

  it('a closed name request does not block a normal claim', async () => {
    checkReply = { status: 'free' };
    form({ initialName: 'alice-dev', nameRequestClosed: 'Name requests open on 9 February 2027.' });
    await screen.findByText('alice-dev.podu.dev is free');
    expect(screen.getByRole('button', { name: /^Claim / })).toBeEnabled();
  });

  it('shows the early-access note under the form', () => {
    form({ earlyAccessNote: 'Early access: up to 2 pods each until 9 February 2027, then 5.' });
    expect(screen.getByText('Early access: up to 2 pods each until 9 February 2027, then 5.')).toBeInTheDocument();
  });

  it('"Claim another pod" after a sent request starts a fresh form', async () => {
    posts.push(() => reply({ ok: true }, 201));
    form();
    await fillValid();
    fireEvent.click(sendButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Claim another pod' }));
    expect(screen.getByLabelText('Pod name')).toHaveValue('');
  });

  it('switches the heading, the name status and the button; no claim button; a reason textarea', async () => {
    form();
    expect(await screen.findByText('Available on request.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Ask for this name');
    // The check's "Ask for it from My Pods" hint is replaced by this flow, never shown as an error.
    expect(screen.queryByText(REQUEST_MSG)).toBeNull();
    expect(screen.getByLabelText('Pod name')).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('button', { name: /^Claim / })).toBeNull();
    expect(sendButton()).toBeDisabled();
    expect(reasonBox().tagName).toBe('TEXTAREA');
    expect(reasonBox()).toHaveAttribute('maxlength', '500');
  });

  it('needs a 10–500 character reason before it can be sent', async () => {
    form();
    await fillValid();
    expect(sendButton()).toBeEnabled();
    fireEvent.change(reasonBox(), { target: { value: 'too short' } });
    expect(sendButton()).toBeDisabled();
    expect(screen.getByText('Tell us why you need it in 10 to 500 characters.')).toBeInTheDocument();
  });

  it('201: runs v3 for "name_request", posts the request and shows the success panel without DNS progress', async () => {
    posts.push(() => reply({ ok: true }, 201));
    form();
    await fillValid();
    fireEvent.click(sendButton());
    expect(await screen.findByRole('heading', { level: 1, name: "Request sent. We'll email you when it's decided." })).toBeInTheDocument();
    expect(rc.getV3Token).toHaveBeenCalledWith('name_request');
    expect(postBody(0)).toEqual({ name: 'ai', reason: REASON, recaptchaToken: 'v3tok' });
    expect(screen.queryByText(/Creating DNS records/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to My Pods' })).toHaveAttribute('href', '/pods');
    expect(screen.getByRole('link', { name: 'See my requests' })).toHaveAttribute('href', '/requests');
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some(([u, i]) => u === '/api/pods' && (i as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });

  it('while sending, the form stays with a busy button (no progress panel)', async () => {
    let finish!: (r: Response) => void;
    posts.push(() => new Promise<Response>((res) => (finish = res)));
    form();
    await fillValid();
    fireEvent.click(sendButton());
    expect(await screen.findByRole('button', { name: 'Sending…' })).toBeDisabled();
    expect(screen.getByLabelText('Pod name')).toBeInTheDocument();
    await act(async () => finish(new Response(JSON.stringify({ ok: true }), { status: 201 })));
    expect(await screen.findByRole('heading', { level: 1, name: "Request sent. We'll email you when it's decided." })).toBeInTheDocument();
  });

  it('409: shows the API message and keeps the values', async () => {
    posts.push(() => reply({ error: 'Someone has already asked for this name.' }, 409));
    form();
    await fillValid();
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone has already asked for this name.');
    expect(reasonBox()).toHaveValue(REASON);
    expect(sendButton()).toBeEnabled();
  });

  it('a v2 challenge renders the checkbox and resubmits the request with the v2 and challenge tokens', async () => {
    let solve!: (t: string) => void;
    rc.renderV2.mockImplementation(() => new Promise<string>((res) => (solve = res)));
    posts.push(() => reply({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: 'ct1' }, 400));
    posts.push(() => reply({ ok: true }, 201));
    form();
    await fillValid();
    fireEvent.click(sendButton());
    expect(await screen.findByText("Please confirm you're human.")).toBeInTheDocument();
    await waitFor(() => expect(rc.renderV2).toHaveBeenCalledTimes(1));
    await act(async () => solve('v2tok'));
    expect(await screen.findByRole('heading', { level: 1, name: "Request sent. We'll email you when it's decided." })).toBeInTheDocument();
    expect(postBody(1)).toEqual({ name: 'ai', reason: REASON, recaptchaV2Token: 'v2tok', challengeToken: 'ct1' });
  });

  it('a free name keeps the normal claim flow and no reason box', async () => {
    checkReply = { status: 'free' };
    form({ initialName: 'alice-dev' });
    expect(await screen.findByText('alice-dev.podu.dev is free')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Claim a pod');
    expect(screen.queryByLabelText('Why do you need this name?')).toBeNull();
    expect(screen.getByRole('button', { name: /^Claim / })).toBeInTheDocument();
  });
});
