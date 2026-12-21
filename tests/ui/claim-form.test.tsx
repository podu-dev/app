import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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
import { CLAIM_HOSTS } from '@/app/(dash)/pods/[name]/_components/hosts';
import { HOSTS } from '@/content/site/home/hosts';

type FormProps = Omit<ClaimFormProps, 'aside'>;
const OPEN: FormProps = { initialName: '', availability: { kind: 'open' }, nameRequestClosed: null, earlyAccessNote: null, podsLeft: 4, limit: 5, siteUrl: 'https://www.podu.dev' };
// The page passes the server-rendered side column in; render it the same way here.
const form = (over: Partial<FormProps> = {}) => {
  const p = { ...OPEN, ...over };
  return render(<ClaimForm {...p} aside={<ClaimAside limit={p.limit} siteUrl={p.siteUrl} />} />);
};
const DAY = 86_400_000;
const RESERVED = { status: 'reserved', pod: { name: 'alice-dev', reservedUntil: new Date(Date.now() + 14 * DAY - 60_000).toISOString() } };
const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

let fetchMock: ReturnType<typeof vi.fn>;
let checkReply: unknown;
let posts: Array<() => Promise<Response>>;

beforeEach(() => {
  checkReply = { status: 'free' };
  posts = [];
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/claim/check') return reply(checkReply);
    if (url === '/api/pods' && init?.method === 'POST') {
      const next = posts.shift();
      if (!next) throw new Error('unexpected POST');
      return next();
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  rc.preloadRecaptcha.mockClear();
  rc.getV3Token.mockClear();
  rc.renderV2.mockReset().mockResolvedValue('v2tok');
  router.refresh.mockClear();
});

afterEach(() => vi.unstubAllGlobals());

// jsdom's accessible-name maths puts a space between PodAddress's two spans; browsers don't. Match on text instead.
const h1 = async (text: string | RegExp) => {
  const el = await screen.findByRole('heading', { level: 1, name: (_, e) => !!e.textContent && (typeof text === 'string' ? e.textContent.trim() === text : text.test(e.textContent)) });
  return el;
};
const nameInput = () => screen.getByLabelText('Pod name') as HTMLInputElement;
const claimButton = () => screen.getByRole('button', { name: /^Claim / });
const postCalls = () => fetchMock.mock.calls.filter(([u, i]) => u === '/api/pods' && (i as RequestInit | undefined)?.method === 'POST');
const postBody = (n: number) => JSON.parse(String((postCalls()[n][1] as RequestInit).body)) as Record<string, unknown>;
const checkBodies = () => fetchMock.mock.calls.filter(([u]) => u === '/api/claim/check').map(([, i]) => JSON.parse(String((i as RequestInit).body)) as { name: string });

/** A free name: a claim asks for nothing else. */
async function fillValid(name = 'alice-dev') {
  await screen.findByText(`${name}.podu.dev is free`);
}

describe('ClaimForm', () => {
  it('prefills the name, checks it at once with a same-origin POST and shows it is free', async () => {
    form({ initialName: 'alice-dev' });
    expect(nameInput().value).toBe('alice-dev');
    expect(await screen.findByText('alice-dev.podu.dev is free')).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls.find(([u]) => u === '/api/claim/check')!;
    expect(url).toBe('/api/claim/check');
    expect(init).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal) });
    expect(new Headers((init as RequestInit).headers).get('content-type')).toBe('application/json');
    expect(checkBodies()).toEqual([{ name: 'alice-dev' }]);
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith('/api/check'))).toBe(false);
  });

  it('normalises a prefilled name (upper case, stray characters) and checks the normalised name', async () => {
    form({ initialName: 'Alice_Dev!' });
    expect(nameInput().value).toBe('alicedev');
    expect(await screen.findByText('alicedev.podu.dev is free')).toBeInTheDocument();
    expect(checkBodies()).toEqual([{ name: 'alicedev' }]);
  });

  it('a 63+ character prefill is cut to 63', () => {
    form({ initialName: 'a'.repeat(80) });
    expect(nameInput().value).toBe('a'.repeat(63));
  });

  it('shows the pods left on the account from the server, with the personal limit', () => {
    form({ podsLeft: 9, limit: 12 });
    expect(screen.getByText('9 of 12 pods left')).toBeInTheDocument();
    expect(screen.getByText(/Up to 12 pods per account/)).toBeInTheDocument();
  });

  it('one pod left of one reads "1 of 1 pod left"', () => {
    form({ podsLeft: 1, limit: 1 });
    expect(screen.getByText('1 of 1 pod left')).toBeInTheDocument();
  });

  it('lowercases and strips the name as you type', async () => {
    form();
    fireEvent.change(nameInput(), { target: { value: 'Bob X!' } });
    expect(nameInput().value).toBe('bobx');
  });

  it('shows the validation messages and why Claim is not ready yet', async () => {
    checkReply = { status: 'reserved', message: 'Reserved. Names like admin and api are kept for the platform.' };
    form({ initialName: 'admin' });
    expect(await screen.findByText('Reserved. Names like admin and api are kept for the platform.')).toBeInTheDocument();
    expect(claimButton()).toBeDisabled();
    expect(screen.getByText('Fix the pod name first.')).toBeInTheDocument();

    checkReply = { status: 'free' };
    fireEvent.change(nameInput(), { target: { value: 'alice-dev' } });
    await screen.findByText('alice-dev.podu.dev is free');
    expect(screen.queryByLabelText('Vercel target')).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(claimButton()).toBeEnabled();
    fireEvent.change(nameInput(), { target: { value: '' } });
    expect(screen.getByText('Enter a name.')).toBeInTheDocument();
    expect(claimButton()).toBeDisabled();
    fireEvent.change(nameInput(), { target: { value: 'alice-dev' } });
    await screen.findByText('alice-dev.podu.dev is free');
    expect(claimButton()).toHaveTextContent('Claim alice-dev.podu.dev');
  });

  it('a taken name shows the message with two suggestions', async () => {
    checkReply = { status: 'taken', message: 'Taken.' };
    form({ initialName: 'alice' });
    expect(await screen.findByText('Taken. Try alice-dev or alicecodes.')).toBeInTheDocument();
  });

  it('loads reCAPTCHA only after a field is focused, and keeps the notice visible', () => {
    form({ initialName: 'alice-dev' });
    expect(screen.getByText(/Protected by reCAPTCHA/)).toBeVisible();
    expect(rc.preloadRecaptcha).not.toHaveBeenCalled();
    act(() => nameInput().focus());
    expect(rc.preloadRecaptcha).toHaveBeenCalled();
  });

  it('201: runs v3 for "claim", posts the name only and shows "is yours" with the 14-day countdown and its date', async () => {
    const until = new Date(Date.now() + 14 * DAY - 60_000);
    posts.push(() => reply({ status: 'reserved', pod: { name: 'alice-dev', reservedUntil: until.toISOString() } }, 201));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    const title = await h1(/alice-dev\.podu\.dev is yours/);
    expect(title).toHaveFocus();
    expect(rc.getV3Token).toHaveBeenCalledWith('claim');
    expect(postBody(0)).toEqual({ name: 'alice-dev', recaptchaToken: 'v3tok' });
    const init = postCalls()[0][1] as RequestInit;
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(screen.getByText('14 days left to point it')).toBeInTheDocument();
    const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(until);
    expect(screen.getByText(date)).toBeInTheDocument();
    expect(screen.getByText(/Reserved · not pointed yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Point it now' })).toHaveAttribute('href', '/pods/alice-dev');
    expect(screen.getByRole('link', { name: 'Go to My Pods' })).toHaveAttribute('href', '/pods');
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it('a success without a readable date still says 14 days, without a date', async () => {
    posts.push(() => reply({ status: 'reserved', pod: { name: 'alice-dev' } }, 201));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    expect(await h1(/is yours/)).toBeInTheDocument();
    expect(screen.getByText('14 days left to point it')).toBeInTheDocument();
    expect(screen.getByText(/Point it within 14 days to keep it/)).toBeInTheDocument();
  });

  it('while claiming, the button is busy and disabled (no progress theatre: a claim makes no DNS change)', async () => {
    let finish!: (r: Response) => void;
    posts.push(() => new Promise<Response>((res) => (finish = res)));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    expect(await screen.findByRole('button', { name: 'Claiming…' })).toBeDisabled();
    expect(screen.queryByRole('list', { name: 'Progress' })).toBeNull();
    await act(async () => finish(new Response(JSON.stringify(RESERVED), { status: 201 })));
    expect(await h1(/is yours/)).toBeInTheDocument();
  });

  it('a v2 challenge renders the checkbox in the form and resubmits with recaptchaV2Token and the challengeToken', async () => {
    let solve!: (t: string) => void;
    rc.renderV2.mockImplementation(() => new Promise<string>((res) => (solve = res)));
    posts.push(() => reply({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: 'ct1' }, 400));
    posts.push(() => reply(RESERVED, 201));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    expect(await screen.findByText("Please confirm you're human.")).toBeInTheDocument();
    const box = screen.getByTestId('recaptcha-v2');
    await waitFor(() => expect(rc.renderV2).toHaveBeenCalledTimes(1));
    expect(box.contains((rc.renderV2.mock.calls[0] as unknown as [HTMLElement])[0])).toBe(true);
    expect(box.closest('form')).not.toBeNull();
    expect(claimButton()).toBeDisabled();
    expect(nameInput().value).toBe('alice-dev');
    await act(async () => solve('v2tok'));
    expect(await h1(/is yours/)).toBeInTheDocument();
    expect(postCalls()).toHaveLength(2);
    expect(postBody(1)).toEqual({ name: 'alice-dev', recaptchaV2Token: 'v2tok', challengeToken: 'ct1' });
    expect(postBody(0)).not.toHaveProperty('challengeToken');
    expect(rc.getV3Token).toHaveBeenCalledTimes(1);
  });

  it('a solved v2 challenge does not post once the form is no longer valid; Claim then uses the kept token', async () => {
    let solve!: (t: string) => void;
    rc.renderV2.mockImplementation(() => new Promise<string>((res) => (solve = res)));
    posts.push(() => reply({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: 'ct1' }, 400));
    posts.push(() => reply(RESERVED, 201));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    expect(await screen.findByText("Please confirm you're human.")).toBeInTheDocument();
    await waitFor(() => expect(rc.renderV2).toHaveBeenCalledTimes(1));
    fireEvent.change(nameInput(), { target: { value: '' } });
    await act(async () => solve('v2tok'));
    expect(postCalls()).toHaveLength(1);
    expect(screen.getByText('Fix the pod name first.')).toBeInTheDocument();
    expect(claimButton()).toBeDisabled();

    fireEvent.change(nameInput(), { target: { value: 'alice-dev' } });
    await fillValid();
    expect(claimButton()).toBeEnabled();
    fireEvent.click(claimButton());
    expect(await h1(/is yours/)).toBeInTheDocument();
    expect(postCalls()).toHaveLength(2);
    expect(postBody(1)).toEqual({ name: 'alice-dev', recaptchaV2Token: 'v2tok', challengeToken: 'ct1' });
    expect(rc.getV3Token).toHaveBeenCalledTimes(1);
  });

  it('a solved v2 challenge does not post after the name became taken', async () => {
    let solve!: (t: string) => void;
    rc.renderV2.mockImplementation(() => new Promise<string>((res) => (solve = res)));
    posts.push(() => reply({ error: "Please confirm you're human.", challenge: 'v2' }, 400));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    expect(await screen.findByText("Please confirm you're human.")).toBeInTheDocument();
    await waitFor(() => expect(rc.renderV2).toHaveBeenCalledTimes(1));
    checkReply = { status: 'taken' };
    fireEvent.change(nameInput(), { target: { value: 'bob' } });
    expect(await screen.findByText('Taken. Try bob-dev or bobcodes.')).toBeInTheDocument();
    await act(async () => solve('v2tok'));
    expect(postCalls()).toHaveLength(1);
    expect(claimButton()).toBeDisabled();
  });

  it('a kept v2 token the API rejects as expired brings back a fresh checkbox, and solving it posts once', async () => {
    let solve!: (t: string) => void;
    rc.renderV2.mockImplementation(() => new Promise<string>((res) => (solve = res)));
    posts.push(() => reply({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: 'ct1' }, 400));
    posts.push(() => reply({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: 'ct2' }, 400));
    posts.push(() => reply(RESERVED, 201));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    await waitFor(() => expect(rc.renderV2).toHaveBeenCalledTimes(1));
    fireEvent.change(nameInput(), { target: { value: '' } });
    await act(async () => solve('stale'));
    fireEvent.change(nameInput(), { target: { value: 'alice-dev' } });
    await fillValid();
    fireEvent.click(claimButton());
    await waitFor(() => expect(rc.renderV2).toHaveBeenCalledTimes(2));
    expect(postBody(1)).toMatchObject({ recaptchaV2Token: 'stale', challengeToken: 'ct1' });
    expect(screen.getAllByTestId('recaptcha-v2')).toHaveLength(1);
    expect(claimButton()).toBeDisabled();
    expect(screen.getByText("Tick the box above to confirm you're human.")).toBeInTheDocument();
    await act(async () => solve('fresh'));
    expect(await h1(/is yours/)).toBeInTheDocument();
    expect(postCalls()).toHaveLength(3);
    expect(postBody(2)).toMatchObject({ recaptchaV2Token: 'fresh', challengeToken: 'ct2' });
    expect(rc.getV3Token).toHaveBeenCalledTimes(1);
  });

  it('a 400 without a challenge after a v2 attempt drops the challenge token; the next claim starts over with v3', async () => {
    let solve!: (t: string) => void;
    rc.renderV2.mockImplementation(() => new Promise<string>((res) => (solve = res)));
    posts.push(() => reply({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: 'ct1' }, 400));
    posts.push(() => reply({ error: "Please try again — we couldn't confirm you're human." }, 400));
    posts.push(() => reply(RESERVED, 201));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    await waitFor(() => expect(rc.renderV2).toHaveBeenCalledTimes(1));
    await act(async () => solve('v2tok'));
    expect(await screen.findByText("Please try again — we couldn't confirm you're human.")).toBeInTheDocument();
    expect(screen.queryByTestId('recaptcha-v2')).toBeNull();
    fireEvent.click(claimButton());
    expect(await h1(/is yours/)).toBeInTheDocument();
    expect(postBody(2)).toEqual({ name: 'alice-dev', recaptchaToken: 'v3tok' });
  });

  it('429 from the name check: shows the throttle message under the name and blocks Claim', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/claim/check') return reply({ error: 'Too many checks. Wait a minute and try again.' }, 429);
      throw new Error(`unexpected fetch ${url}`);
    });
    form({ initialName: 'alice-dev' });
    expect(await screen.findByText('Too many checks. Wait a minute and try again.')).toBeInTheDocument();
    expect(screen.queryByText(/is free/)).toBeNull();
  });

  it('409: shows the API message under the name box, focused, and keeps the values', async () => {
    posts.push(() => reply({ error: 'Taken. Try alice-dev-dev or alice-devcodes.' }, 409));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    const msg = await screen.findByRole('alert');
    expect(msg).toHaveTextContent('Taken. Try alice-dev-dev or alice-devcodes.');
    expect(nameInput().value).toBe('alice-dev');
    // The Claim button sits in the name box; the message follows the box and takes focus.
    expect(claimButton().compareDocumentPosition(msg) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Focus moves in an effect after the alert renders, so wait for it.
    await waitFor(() => expect(msg).toHaveFocus());
  });

  it('a reCAPTCHA load failure shows a message instead of posting', async () => {
    rc.getV3Token.mockRejectedValueOnce(new Error('no script') as never);
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't load the human check. Reload the page and try again.");
    expect(postCalls()).toHaveLength(0);
  });
});

describe('ClaimForm: errors shown inline', () => {
  it('a 503 from the API: its message inline, form kept', async () => {
    posts.push(() => reply({ error: 'Claiming is paused for a moment. Try again soon.' }, 503));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Claiming is paused for a moment. Try again soon.');
    // Focus moves to the alert in an effect after it renders.
    await waitFor(() => expect(alert).toHaveFocus());
    expect(nameInput().value).toBe('alice-dev');
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('a network failure: a plain message inline, and Claim works again', async () => {
    posts.push(() => Promise.reject(new TypeError('Failed to fetch')));
    posts.push(() => reply(RESERVED, 201));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't reach Podu. Check your connection and try again.");
    expect(claimButton()).toBeEnabled();
    fireEvent.click(claimButton());
    expect(await h1(/is yours/)).toBeInTheDocument();
  });

  it('a body that is not JSON falls back to a generic message', async () => {
    posts.push(() => Promise.resolve(new Response('<html>oops</html>', { status: 502 })));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
  });
});

describe('ClaimForm: limits and early access', () => {
  it('early access: the note shows and Claim works', async () => {
    posts.push(() => reply(RESERVED, 201));
    form({ initialName: 'alice-dev', podsLeft: 2, limit: 2, earlyAccessNote: 'Early access: up to 2 pods each until 9 February 2027, then 5.' });
    await fillValid();
    expect(screen.getByText('Early access: up to 2 pods each until 9 February 2027, then 5.')).toBeInTheDocument();
    fireEvent.click(claimButton());
    expect(await h1(/is yours/)).toBeInTheDocument();
  });

  it('at the pod limit: Claim is disabled with the limit message', async () => {
    form({ initialName: 'alice-dev', podsLeft: 0, availability: { kind: 'full', reason: "You've used all 5 pods. Delete one to claim another." } });
    await fillValid();
    expect(claimButton()).toBeDisabled();
    expect(screen.getByText("You've used all 5 pods. Delete one to claim another.")).toBeInTheDocument();
    expect(screen.getByText('0 of 5 pods left')).toBeInTheDocument();
  });
});

describe('ClaimForm: consent and links', () => {
  it('claiming agrees to the Terms and the Acceptable Use Policy, linked on www (no old dash paths)', () => {
    form({ initialName: 'alice-dev' });
    const note = screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'By claiming, you agree to the Terms and the Acceptable Use Policy.');
    expect(within(note).getByRole('link', { name: 'Terms' })).toHaveAttribute('href', 'https://www.podu.dev/terms');
    expect(within(note).getByRole('link', { name: 'Acceptable Use Policy' })).toHaveAttribute('href', 'https://www.podu.dev/acceptable-use');
    expect(screen.getByRole('link', { name: /Full rules/ })).toHaveAttribute('href', 'https://www.podu.dev/rules');
    for (const a of screen.getAllByRole('link')) expect(a.getAttribute('href')).not.toMatch(/^\/(terms|privacy|acceptable-use|lookup|rules)/);
    expect(screen.queryByRole('button', { name: 'Sign in with GitHub' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not you?' })).toBeNull();
  });

  it('every button does something or is disabled with a reason', async () => {
    form({ initialName: 'admin' });
    checkReply = { status: 'reserved', message: 'Reserved.' };
    for (const b of screen.getAllByRole('button')) {
      if (b.hasAttribute('disabled')) expect(b.getAttribute('aria-describedby')).toBeTruthy();
    }
  });
});

describe('claim hosts', () => {
  it('starts with the home page hosts in the same order, linking to the same guide pages', () => {
    expect(CLAIM_HOSTS.slice(0, 5).map((h) => h.guide)).toEqual(HOSTS.slice(0, 5).map((h) => h.guide));
    expect(CLAIM_HOSTS.at(-1)!.guide).toBe(HOSTS.at(-1)!.guide);
  });
  it('the own-server card says A (IPv4 only), on Claim and Home', () => {
    expect(CLAIM_HOSTS.find((h) => h.id === 'server')!.type).toBe('A');
    expect(HOSTS.find((h) => h.guide === 'own-server')!.record).toBe('A');
    expect(JSON.stringify([CLAIM_HOSTS, HOSTS])).not.toMatch(/AAAA|IPv6/);
  });
});

describe('ClaimForm: layout', () => {
  it('the Claim button sits in the name box: visible word "Claim", the full address for screen readers', async () => {
    form({ initialName: 'alice-dev' });
    await fillValid();
    const b = claimButton();
    expect(b).toHaveAccessibleName('Claim alice-dev.podu.dev');
    expect(b.textContent?.startsWith('Claim')).toBe(true);
    expect(nameInput().closest('form')!.contains(b)).toBe(true);
    // The box holds the input, the suffix and the button.
    expect(b.parentElement!.contains(nameInput())).toBe(true);
  });

  it('at the limit the disabled reason sits under the box with an icon and is the button\'s description', async () => {
    form({ initialName: 'alice-dev', podsLeft: 0, limit: 2, availability: { kind: 'full', reason: "You've used all 2 pods. Delete one to claim another." } });
    await fillValid();
    const reason = document.getElementById(claimButton().getAttribute('aria-describedby')!)!;
    expect(reason).toHaveTextContent("You've used all 2 pods. Delete one to claim another.");
    expect(reason.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it('pods left in the heading row; the side column is labelled and has the three steps and the rules', () => {
    form({ podsLeft: 2, limit: 5 });
    expect(screen.getByText('2 of 5 pods left')).toBeInTheDocument();
    const aside = screen.getByRole('complementary', { name: 'How claiming works' });
    expect(within(aside).getAllByRole('listitem')).toHaveLength(3);
    expect(within(aside).getByRole('heading', { level: 2, name: 'Name rules' })).toBeInTheDocument();
  });

  it('early access: an outline "Early access" badge with the note, in the panel foot', () => {
    form({ initialName: 'alice-dev', earlyAccessNote: 'Early access: up to 2 pods each until 9 February 2027, then 5.' });
    const badge = screen.getByText('Early access');
    expect(badge).toHaveAttribute('data-tone', 'outline');
    expect(badge.parentElement).toHaveTextContent('Early access: up to 2 pods each until 9 February 2027, then 5.');
  });

  it('a refused name shows the reason with an icon, in the danger style, as the field description', async () => {
    checkReply = { status: 'reserved', message: 'Reserved. Names like admin and api are kept for the platform.' };
    form({ initialName: 'admin' });
    const msg = await screen.findByText('Reserved. Names like admin and api are kept for the platform.');
    expect(msg.parentElement!.querySelector('svg')).not.toBeNull();
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById(nameInput().getAttribute('aria-describedby')!)!.contains(msg)).toBe(true);
  });

  it('success: an ok callout and a warn callout with the countdown badge (warn tone)', async () => {
    posts.push(() => reply(RESERVED, 201));
    form({ initialName: 'alice-dev' });
    await fillValid();
    fireEvent.click(claimButton());
    await h1(/alice-dev\.podu\.dev is yours/);
    expect(screen.getByText('Claimed and reserved for you.').closest('[data-tone]')).toHaveAttribute('data-tone', 'ok');
    const countdown = screen.getByText('14 days left to point it');
    expect(countdown).toHaveAttribute('data-tone', 'warn');
    expect(countdown.closest('[data-tone="warn"]:not(span)')).not.toBeNull();
  });
});
