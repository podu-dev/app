import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { HTTPS_PROBLEMS, type HttpsProblem } from '@/lib/net/reach';
import { NOW, OPEN_REQUESTS, detailOf, pod, renderPod, reply, section, targetInput } from './pod-page-helpers';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, replace: vi.fn() }), usePathname: () => '/pods/alice' }));

const { checkLines } = await import('@/app/(dash)/pods/[name]/_components/check-now');
const { CLAIM_HOSTS, HTTPS_PROBLEM_TEXT, HTTPS_SETTLING, HTTPS_STEPS } = await import('@/app/(dash)/pods/[name]/_components/hosts');
const { requestAutoCheck, takeAutoCheck } = await import('@/app/(dash)/pods/[name]/_components/auto-check');
const { PodDetailView } = await import('@/app/(dash)/pods/[name]/_components/pod-detail');

const CHECK_URL = '/api/pods/alice/check';
const checked = (httpsProblem: HttpsProblem | null, over: Record<string, unknown> = {}) =>
  ({ resolves: true, reaches: true, https: httpsProblem === null, httpsProblem, at: NOW.toISOString(), ...over }) as const;

let fetchMock: ReturnType<typeof vi.fn>;
/** PATCH answers `patch`; the check route answers `check`. */
function routes(patch: () => Promise<Response>, check: () => Promise<Response>) {
  fetchMock.mockImplementation((url: string) => (url === CHECK_URL ? check() : patch()));
}
const checkCalls = () => fetchMock.mock.calls.filter((c) => c[0] === CHECK_URL);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  refresh.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe('checkLines: why HTTPS failed, in plain words, with the host’s next step', () => {
  it('HTTPS works: no reason, no step', () => {
    expect(checkLines(checked(null), { host: 'vercel' })).toEqual(['The address resolves in DNS.', 'Your host answers over HTTPS.']);
  });

  it.each(HTTPS_PROBLEMS.map((p) => [p]))('%s: answering over plain HTTP alone is a problem, with the reason sentence', (p) => {
    const lines = checkLines(checked(p), { host: 'other' });
    expect(lines[1]).toBe('Your host answers, but not over HTTPS yet. .dev only works over HTTPS.');
    expect(lines[2]).toBe(HTTPS_PROBLEM_TEXT[p]);
    expect(lines.join(' ')).not.toMatch(/live/i);
  });

  it('a known host adds its step for the reason; Vercel and GitHub Pages reuse their Point it next step', () => {
    const vercel = CLAIM_HOSTS.find((h) => h.id === 'vercel')!;
    expect(checkLines(checked('name-mismatch'), { host: 'vercel' })).toEqual([
      'The address resolves in DNS.',
      'Your host answers, but not over HTTPS yet. .dev only works over HTTPS.',
      HTTPS_PROBLEM_TEXT['name-mismatch'],
      vercel.next,
    ]);
    expect(checkLines(checked('untrusted'), { host: 'ghpages' })).toContain(
      'GitHub can take up to 24 hours to issue the certificate. Then tick Enforce HTTPS in Settings › Pages.',
    );
    expect(checkLines(checked('refused'), { host: 'server' })).toContain('Check that ports 80 and 443 are open on the server’s firewall.');
  });

  it('no step for that reason or host: nothing invented; not reaching at all says to check the host', () => {
    expect(checkLines(checked('timeout'), { host: 'vercel' })).toHaveLength(3);
    expect(checkLines(checked('name-mismatch'), { host: 'ns' })).toHaveLength(3);
    expect(checkLines(checked('refused', { reaches: false }), { host: 'vercel' })).toEqual([
      'The address resolves in DNS.',
      'Your host didn’t answer.',
      HTTPS_PROBLEM_TEXT.refused,
      'Check the domain settings at your host.',
    ]);
    // An answer from an older server without the reason still reads as a problem.
    expect(checkLines({ resolves: true, reaches: true, https: false })).toContain('Turn on HTTPS at your host.');
  });

  it('"a few minutes" only for name-mismatch or untrusted, and only while settling', () => {
    expect(checkLines(checked('name-mismatch'), { host: 'netlify', settling: true }).at(-1)).toBe(HTTPS_SETTLING);
    expect(checkLines(checked('untrusted'), { host: 'netlify', settling: true }).at(-1)).toBe(HTTPS_SETTLING);
    expect(checkLines(checked('untrusted'), { host: 'netlify', settling: false })).not.toContain(HTTPS_SETTLING);
    expect(checkLines(checked('expired'), { host: 'netlify', settling: true })).not.toContain(HTTPS_SETTLING);
    expect(checkLines(checked('refused'), { host: 'netlify', settling: true })).not.toContain(HTTPS_SETTLING);
  });

  it('every host, other and own server included, has a step for name-mismatch and untrusted; no em or en dashes', () => {
    expect(Object.keys(HTTPS_STEPS).sort()).toEqual(CLAIM_HOSTS.map((h) => h.id).sort());
    for (const h of CLAIM_HOSTS) {
      expect(HTTPS_STEPS[h.id]['name-mismatch'], h.id).toBeTruthy();
      expect(HTTPS_STEPS[h.id].untrusted, h.id).toBeTruthy();
    }
    const all = [...Object.values(HTTPS_PROBLEM_TEXT), HTTPS_SETTLING, ...Object.values(HTTPS_STEPS).flatMap((s) => Object.values(s))];
    for (const t of all) expect(t).not.toMatch(/[–—]/);
  });

  it('lines shown together use one apostrophe style (curly, as in hosts.ts)', () => {
    const shown = [
      ...checkLines(checked('refused', { resolves: false, reaches: false }), { host: 'server' }),
      ...checkLines(checked('untrusted'), { host: 'codeberg', settling: true }),
      ...HTTPS_PROBLEMS.flatMap((p) => checkLines(checked(p, { reaches: false }), { host: 'railway' })),
    ];
    for (const l of shown) expect(l).not.toContain("'");
  });
});

describe('Check now on the pod page: the reason and the host step', () => {
  it('a Vercel pod whose certificate is for another name: the reason, then Vercel’s step, in the live region', async () => {
    fetchMock.mockReturnValue(reply(checked('name-mismatch')));
    renderPod(pod());
    click('Check now');
    expect(await screen.findByText('Checked just now.')).toBeInTheDocument();
    // Overview holds two live regions now: Point it's (inside) and Check now's (the foot, last).
    const live = within(section('overview')).getAllByRole('status').at(-1)!;
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveTextContent(HTTPS_PROBLEM_TEXT['name-mismatch']);
    expect(live).toHaveTextContent('Open your project, go to Settings › Domains and add this address.');
    // Not pointed in this session: no "few minutes".
    expect(live).not.toHaveTextContent(HTTPS_SETTLING);
  });

  it('own server, nothing on 443: the firewall step', async () => {
    fetchMock.mockReturnValue(reply(checked('refused', { reaches: false })));
    renderPod(pod({ host: 'server', records: { '@': { A: ['203.0.113.10'] } } }));
    click('Check now');
    expect(await screen.findByText('Checked just now.')).toBeInTheDocument();
    expect(section('overview')).toHaveTextContent('Check that ports 80 and 443 are open on the server’s firewall.');
  });

  it('an unknown reason from the server is ignored (no sentence), never shown raw', async () => {
    fetchMock.mockReturnValue(reply(checked(null, { https: false, httpsProblem: 'Hostname/IP does not match' })));
    renderPod(pod());
    click('Check now');
    expect(await screen.findByText('Checked just now.')).toBeInTheDocument();
    expect(section('overview')).not.toHaveTextContent('Hostname/IP');
    expect(section('overview')).toHaveTextContent('Turn on HTTPS at your host.');
  });
});

describe('Check now runs once by itself after Point it saves', () => {
  const repoint = async (target: string) => {
    click('Change where it points');
    fireEvent.change(targetInput(), { target: { value: target } });
    click('Save change');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  };

  it('after a repoint DNS has (200): one check, with the new host’s step and "a few minutes"', async () => {
    routes(() => reply({ status: 'active' }, 200), () => reply(checked('name-mismatch')));
    const { rerender } = renderPod(pod());
    await repoint('alice.netlify.app');
    expect(await screen.findByText('Checked just now.')).toBeInTheDocument();
    expect(checkCalls()).toEqual([[CHECK_URL, { method: 'POST' }]]);
    // Overview holds two live regions now: Point it's (inside) and Check now's (the foot, last).
    const live = within(section('overview')).getAllByRole('status').at(-1)!;
    expect(live).toHaveTextContent(HTTPS_PROBLEM_TEXT['name-mismatch']);
    expect(live).toHaveTextContent('In Domain management, add this address as a custom domain');
    expect(live).toHaveTextContent(HTTPS_SETTLING);
    // Re-renders (the refresh landing) never check again.
    const next = pod({ host: 'netlify', records: { '@': { CNAME: 'alice.netlify.app' } } });
    rerender(<PodDetailView detail={detailOf(next)} login="alice" now={NOW} siteUrl="https://www.podu.dev" availability={OPEN_REQUESTS} />);
    rerender(<PodDetailView detail={detailOf(next)} login="alice" now={NOW} siteUrl="https://www.podu.dev" availability={OPEN_REQUESTS} />);
    await act(async () => {});
    expect(checkCalls()).toHaveLength(1);
  });

  it('a reserved pod: Check now appears after the refresh and runs once then', async () => {
    routes(() => reply({ status: 'active' }, 200), () => reply(checked('untrusted')));
    const { rerender } = renderPod(pod({ status: 'reserved' }));
    fireEvent.change(targetInput(), { target: { value: 'alice.github.io' } });
    click('Point alice');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(checkCalls()).toHaveLength(0);
    const pointed = pod({ host: 'ghpages', records: { '@': { CNAME: 'alice.github.io' } } });
    rerender(<PodDetailView detail={detailOf(pointed)} login="alice" now={NOW} siteUrl="https://www.podu.dev" availability={OPEN_REQUESTS} />);
    expect(await screen.findByText('Checked just now.')).toBeInTheDocument();
    expect(section('overview')).toHaveTextContent('GitHub can take up to 24 hours to issue the certificate.');
    expect(section('overview')).toHaveTextContent(HTTPS_SETTLING);
    rerender(<PodDetailView detail={detailOf(pointed)} login="alice" now={NOW} siteUrl="https://www.podu.dev" availability={OPEN_REQUESTS} />);
    await act(async () => {});
    expect(checkCalls()).toHaveLength(1);
  });

  it('no check while the change is still on its way (202)', async () => {
    routes(() => reply({ status: 'pending' }, 202), () => reply(checked(null)));
    renderPod(pod());
    await repoint('new.vercel-dns.com');
    await act(async () => {});
    expect(checkCalls()).toHaveLength(0);
  });

  it('the hourly limit refuses it: nothing shown, no alert; the button still works and shows its own refusal', async () => {
    const limited = () => reply({ error: "You've checked this pod 6 times this hour. Try again later." }, 429);
    routes(() => reply({ status: 'active' }, 200), limited);
    renderPod(pod());
    await repoint('alice.netlify.app');
    await vi.waitFor(() => expect(checkCalls()).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Checked just now.')).toBeNull();
    click('Check now');
    expect(await screen.findByRole('alert')).toHaveTextContent("You've checked this pod 6 times this hour.");
    expect(checkCalls()).toHaveLength(2);
  });

  it('another pod’s request never runs a check on this pod’s page', async () => {
    routes(() => reply({ status: 'active' }, 200), () => reply(checked(null)));
    renderPod(pod());
    act(() => requestAutoCheck('bob', 'vercel'));
    await act(async () => {});
    expect(checkCalls()).toHaveLength(0);
    expect(takeAutoCheck('bob')).toEqual(expect.objectContaining({ host: 'vercel' }));
  });

  it('a request is taken once, and dropped when nobody took it within two minutes', () => {
    requestAutoCheck('bob', 'vercel', 1_000);
    expect(takeAutoCheck('bob', 2_000)).toEqual({ host: 'vercel', at: 1_000 });
    expect(takeAutoCheck('bob', 2_000)).toBeNull();
    requestAutoCheck('bob', 'vercel', 1_000);
    expect(takeAutoCheck('bob', 1_000 + 2 * 60_000)).toBeNull();
  });
});
