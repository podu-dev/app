import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { PodDetail } from '@/lib/pods/detail';
import { setFakeAdmins } from '../helpers/session';
import { NOW, pod, reply, renderPod, section, targetInput } from './pod-page-helpers';

const refresh = vi.fn();
const replace = vi.fn();
const redirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT ${url}`);
});
const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, replace }),
  usePathname: () => '/pods/alice',
  redirect: (url: string) => redirect(url),
  notFound: () => notFound(),
  permanentRedirect: (url: string) => {
    throw new Error(`NEXT_PERMANENT_REDIRECT ${url}`);
  },
}));

const sessionUser = vi.fn();
vi.mock('@/lib/api/http', () => ({ sessionUser: () => sessionUser() }));
vi.mock('@/lib/admin/guard', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/guard')>()), isAdminUser: (await import('../helpers/session')).fakeIsAdminUser }));
vi.mock('@/lib/deps', () => ({ getDeps: () => ({ fake: true, now: () => NOW }) }));
const getMyPodDetail = vi.fn();
vi.mock('@/lib/pods/detail', () => ({ getMyPodDetail: (...a: unknown[]) => getMyPodDetail(...a) }));
const listMyPods = vi.fn();
vi.mock('@/lib/pods/queries', () => ({ listMyPods: (...a: unknown[]) => listMyPods(...a) }));
const listMyNsRequests = vi.fn();
vi.mock('@/lib/requests/ns', () => ({ listMyNsRequests: (...a: unknown[]) => listMyNsRequests(...a) }));
const listMyNameRequests = vi.fn();
vi.mock('@/lib/requests/names', () => ({ listMyNameRequests: (...a: unknown[]) => listMyNameRequests(...a) }));
const listMyMxRequests = vi.fn();
vi.mock('@/lib/requests/mx', () => ({ listMyMxRequests: (...a: unknown[]) => listMyMxRequests(...a) }));
const accountStatus = vi.fn();
vi.mock('@/lib/account/delete', () => ({ accountStatus: (...a: unknown[]) => accountStatus(...a) }));

const { default: PodPage } = await import('@/app/(dash)/pods/[name]/page');
const { Breadcrumbs } = await import('@/components/dash/breadcrumbs');
const { CrumbProvider } = await import('@/components/dash/page-crumb');
const { detailOf } = await import('./pod-page-helpers');

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  refresh.mockReset();
  replace.mockReset();
  redirect.mockClear();
  sessionUser.mockReset();
  getMyPodDetail.mockReset();
  listMyPods.mockReset();
  listMyNsRequests.mockReset().mockResolvedValue([]);
  listMyNameRequests.mockReset().mockResolvedValue([]);
  listMyMxRequests.mockReset().mockResolvedValue([]);
  accountStatus.mockReset().mockResolvedValue({ banned: false });
  delete process.env.PRELAUNCH;
  setFakeAdmins();
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PRELAUNCH;
  setFakeAdmins();
});

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const sent = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body);
const sectionIds = () => Array.from(document.querySelectorAll('section[id]')).map((s) => s.id);

describe('Pod page (/pods/<name>): server checks', () => {
  it('redirects signed-out visitors to sign in, coming back to the pod', async () => {
    sessionUser.mockResolvedValue(null);
    await expect(PodPage({ params: Promise.resolve({ name: 'alice' }) })).rejects.toThrow('NEXT_REDIRECT /signin?callbackUrl=%2Fpods%2Falice');
    expect(getMyPodDetail).not.toHaveBeenCalled();
  });

  it("someone else's pod or no such pod: 404 (the loader answers null for both)", async () => {
    sessionUser.mockResolvedValue({ id: 1, login: 'alice' });
    getMyPodDetail.mockResolvedValue(null);
    await expect(PodPage({ params: Promise.resolve({ name: 'bob' }) })).rejects.toThrow('NEXT_NOT_FOUND');
    expect(getMyPodDetail).toHaveBeenCalledWith({ fake: true, now: expect.any(Function) }, { id: 1, login: 'alice' }, 'bob');
    await expect(PodPage({ params: Promise.resolve({ name: 'not a name' }) })).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('upper case: 308 to the lower-case URL before anything is loaded', async () => {
    sessionUser.mockResolvedValue({ id: 1, login: 'alice' });
    await expect(PodPage({ params: Promise.resolve({ name: 'Alice' }) })).rejects.toThrow('NEXT_PERMANENT_REDIRECT /pods/alice');
    expect(getMyPodDetail).not.toHaveBeenCalled();
  });

  it("renders the owner's pod; the chrome's one breadcrumb names it, and there is no link to the old public page", async () => {
    sessionUser.mockResolvedValue({ id: 1, login: 'alice' });
    getMyPodDetail.mockResolvedValue(detailOf(pod()));
    const view = await PodPage({ params: Promise.resolve({ name: 'alice' }) });
    render(
      <CrumbProvider>
        <Breadcrumbs />
        {view}
      </CrumbProvider>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('alice.podu.dev');
    // The page draws no breadcrumb of its own: the chrome's is the only one, ending in the full address.
    const crumbs = screen.getAllByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbs).toHaveLength(1);
    expect(within(crumbs[0]).getByRole('link', { name: 'My Pods' })).toHaveAttribute('href', '/pods');
    expect(await within(crumbs[0]).findByText('alice.podu.dev')).toHaveAttribute('aria-current', 'page');
    for (const a of screen.getAllByRole('link')) expect(a.getAttribute('href') ?? '').not.toMatch(/\/lookup/);
  });
});

describe('Pod page: email (MX) and NS requests during early access', () => {
  // A pod on A records, so the email section would offer a request.
  const server = () => pod({ host: 'server', records: { '@': { A: ['203.0.113.10'] } } });
  const showPage = async () => {
    sessionUser.mockResolvedValue({ id: 1, login: 'alice', provider: 'github', providerAccountId: '1' });
    getMyPodDetail.mockResolvedValue(detailOf(server()));
    render(await PodPage({ params: Promise.resolve({ name: 'alice' }) }));
  };
  const requestButtons = () => screen.queryAllByRole('button', { name: /^Request (email \(MX\)|own nameservers|new nameservers)$/ });

  it('PRELAUNCH=1, not an admin: each section says in one line when its requests open, the rest under Read more, with no request button', async () => {
    process.env.PRELAUNCH = '1';
    await showPage();
    // The first line (the section's intro) is outside the closed Read more.
    // Both closed and nothing asked: one panel for both, its one line outside the closed Read more.
    const line = within(section('email')).getByText('Email (MX) and nameserver (NS) requests open on 9 February 2027.');
    expect(line.closest('details')).toBeNull();
    expect(within(section('email')).getByRole('heading', { level: 2 })).toHaveTextContent('Email and nameservers');
    expect(document.getElementById('nameservers')).not.toBeNull();
    expect(within(section('email')).getByText('Read more')).toBeInTheDocument();
    expect(requestButtons()).toEqual([]);
  });

  it('PRELAUNCH=1, an admin: the request buttons stay (admins can test them)', async () => {
    process.env.PRELAUNCH = '1';
    setFakeAdmins(1);
    await showPage();
    expect(screen.getByRole('button', { name: 'Request email (MX)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request own nameservers' })).toBeInTheDocument();
    expect(screen.queryByText(/open(s)? on 9 February 2027/)).toBeNull();
  });

  it('PRELAUNCH unset: the request buttons show for everyone', async () => {
    await showPage();
    expect(screen.getByRole('button', { name: 'Request email (MX)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request own nameservers' })).toBeInTheDocument();
  });

  it('a banned account: no request buttons, and it says why', async () => {
    accountStatus.mockResolvedValue({ banned: true });
    await showPage();
    expect(requestButtons()).toEqual([]);
    expect(screen.getAllByText("Your account can't send requests.")).toHaveLength(2);
  });
});

describe('Sections per lifecycle state', () => {
  const ALL = ['overview', 'point', 'records', 'email', 'nameservers', 'verification', 'activity', 'public', 'danger'];

  it.each([
    ['reserved', pod({ status: 'reserved' }), 'Reserved'],
    ['setting-up', pod({ status: 'pending' }), 'Setting up'],
    ['live', pod({ lastCheck: { at: '2026-11-23T09:00:00.000Z', reaches: true, resolves: true } }), 'Live'],
    ['not-reaching', pod({ status: 'broken' }), 'Not reaching site'],
    ['needs-attention', pod({ status: 'pending', rawDnsError: 'permanent: Protected name' }), 'Needs attention'],
  ])('%s: every section in order (Point it inside Overview once pointed), deep-linkable, and its state chip', (key, p, chip) => {
    expect(p.state.key).toBe(key);
    renderPod(p);
    expect(sectionIds()).toEqual(ALL.filter((id) => id !== (key === 'reserved' ? 'overview' : 'point')));
    expect(document.getElementById('point')).not.toBeNull();
    // No jump list: the page is short enough without one.
    expect(screen.queryByRole('navigation', { name: 'Sections of this page' })).toBeNull();
    expect(screen.getAllByText(chip, { exact: true }).length).toBeGreaterThan(0);
  });

  it('suspended: read-only (overview, activity, public record) with the takedown notice and abuse@podu.dev', () => {
    renderPod(pod({ status: 'suspended' }), { publicPod: { name: 'alice', owner: 'alice', ownerProvider: 'github', status: 'taken-down', records: {}, claimedAt: '2026-11-01T10:00:00.000Z', lastScan: null, history: [], verification: [] } });
    expect(sectionIds()).toEqual(['overview', 'activity', 'public']);
    const note = screen.getAllByRole('note').find((n) => n.textContent?.includes('taken down'))!;
    expect(note).toHaveTextContent('This pod was taken down for breaking the rules.');
    expect(within(note).getByRole('link', { name: 'abuse@podu.dev' })).toHaveAttribute('href', 'mailto:abuse@podu.dev');
    for (const name of [/Change where it points/, /Release/, /Add TXT/, /Request/, /Check now/]) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.getAllByText('Taken down', { exact: true }).length).toBeGreaterThan(0);
  });

  it('deleting: status and activity only, read-only', () => {
    renderPod(pod({ status: 'deleting' }));
    expect(sectionIds()).toEqual(['overview', 'activity']);
    expect(screen.getAllByRole('note').some((n) => n.textContent?.includes('Releasing…'))).toBe(true);
    expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual(['Copy address']);
  });

  it('reserved: Point it is the open, highlighted panel; the records table shows the CNAME it will create', () => {
    renderPod(pod({ status: 'reserved' }));
    expect(screen.getByRole('form', { name: 'Point alice.podu.dev' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Point alice' })).toBeInTheDocument();
    expect(screen.getByText('13 days left · Point it by 6 Dec 2026. Claimed 1 Nov 2026.')).toBeInTheDocument();
    expect(document.getElementById('overview')).toBeNull();
    expect(section('point').className).toMatch(/strong/);
    expect(within(section('records')).getByRole('table')).toHaveTextContent('Set when you point it');
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
  });

  it('pointed: Point it is collapsed to "Change where it points"', () => {
    renderPod(pod());
    expect(screen.queryByRole('form', { name: /^Point / })).toBeNull();
    expect(screen.getByRole('button', { name: 'Change where it points' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(section('overview')).getByText('cname.vercel-dns.com')).toBeInTheDocument();
    expect(section('overview')).toHaveTextContent('cname.vercel-dns.comCNAME · Vercel');
    // Point it lives inside Overview once the pod points somewhere.
    expect(section('overview')).toContainElement(screen.getByRole('button', { name: 'Change where it points' }));
    // HTTPS shows only for your own server, where the owner has to act.
    expect(section('overview')).not.toHaveTextContent('provides the certificate');
  });

  it('not-reaching and needs-attention say what to do', () => {
    const { unmount } = renderPod(pod({ status: 'broken' }));
    expect(section('overview')).toHaveTextContent("Your host isn't answering for this address.");
    unmount();
    renderPod(pod({ status: 'pending', rawDnsError: 'permanent: Protected name' }));
    expect(section('overview')).toHaveTextContent("We couldn't apply this pod's DNS records.");
  });
});

describe('Overview: last check and Check now', () => {
  it('shows the last scan in words', () => {
    renderPod(pod({ lastCheck: { at: '2026-11-23T07:00:00.000Z', reaches: false, resolves: true } }));
    expect(section('overview')).toHaveTextContent("Last checkNot reaching your site3 h ago · resolves");
  });

  it('Check now POSTs to the check route and shows the answer in a live region', async () => {
    fetchMock.mockReturnValue(reply({ resolves: true, reaches: true, https: false, at: NOW.toISOString() }));
    renderPod(pod());
    click('Check now');
    expect(await screen.findByText('Checked just now.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/pods/alice/check', { method: 'POST' });
    expect(section('overview')).toHaveTextContent('The address resolves in DNS.');
    expect(section('overview')).toHaveTextContent('Your host answers, but not over HTTPS yet.');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a refusal (rate limit) shows the API message', async () => {
    fetchMock.mockReturnValue(reply({ error: "You've checked this pod 6 times this hour. Try again later." }, 429));
    renderPod(pod());
    click('Check now');
    expect(await screen.findByRole('alert')).toHaveTextContent("You've checked this pod 6 times this hour.");
  });
});

describe('Point it', () => {
  it('a reserved pod points at a host: PATCH with the recognised host, target and its TXT; then the next step', async () => {
    fetchMock.mockReturnValue(reply({ status: 'active' }, 200));
    renderPod(pod({ status: 'reserved', records: { _discord: { TXT: ['dh=0abc'] } } }));
    expect(screen.getByRole('radio', { name: 'CNAME' })).toBeChecked();
    expect(targetInput().value).toBe('');
    fireEvent.change(targetInput(), { target: { value: 'alice.netlify.app' } });
    expect(screen.getByRole('link', { name: /Step-by-step guide for Netlify/ })).toHaveAttribute('href', 'https://www.podu.dev/guides/netlify');
    expect(screen.getByRole('link', { name: /Step-by-step guide for Netlify/ })).toHaveAttribute('target', '_blank');
    click('Point alice');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe('/api/pods/alice');
    expect(fetchMock.mock.calls[0][1].method).toBe('PATCH');
    expect(sent()).toEqual({ host: 'netlify', target: 'alice.netlify.app', txt: [{ preset: 'discord', value: 'dh=0abc' }] });
    expect(await screen.findByText(/Next: In Domain management/)).toBeInTheDocument();
  });

  it('changes where a pointed pod points; 202 says it is on its way; focus returns to the button', async () => {
    fetchMock.mockReturnValue(reply({ status: 'pending' }, 202));
    renderPod(pod());
    click('Change where it points');
    expect(targetInput().value).toBe('cname.vercel-dns.com');
    fireEvent.change(targetInput(), { target: { value: 'new.vercel-dns.com' } });
    click('Save change');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual({ host: 'vercel', target: 'new.vercel-dns.com', txt: [{ preset: 'discord', value: 'dh=0abc' }] });
    expect(await screen.findByText(/Saved\. It goes live as soon as DNS has it\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change where it points' })).toHaveFocus();
  });

  it('any other CNAME target is allowed: sent as other, with the general next step', async () => {
    fetchMock.mockReturnValue(reply({ status: 'active' }, 200));
    renderPod(pod({ status: 'reserved' }));
    fireEvent.change(targetInput(), { target: { value: 'Mysite.Azurewebsites.net' } });
    click('Point alice');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual({ host: 'other', target: 'Mysite.Azurewebsites.net', txt: [] });
    expect(await screen.findByText(/Next: Add this address as a custom domain at your host\. Your host provides the certificate\./)).toBeInTheDocument();
  });

  it('an API error shows inline and nothing refreshes; a network failure shows the retry message', async () => {
    const error = "We can't point a pod at that address. It's flagged by Google Safe Browsing.";
    fetchMock.mockReturnValueOnce(reply({ error }, 400)).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderPod(pod());
    click('Change where it points');
    fireEvent.change(targetInput(), { target: { value: 'bad.example.com' } });
    click('Save change');
    expect(await screen.findByText(error)).toBeInTheDocument();
    click('Save change');
    expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('Cancel and Escape close the form and return focus to its button', () => {
    renderPod(pod());
    click('Change where it points');
    click('Cancel');
    expect(screen.getByRole('button', { name: 'Change where it points' })).toHaveFocus();
    click('Change where it points');
    fireEvent.keyDown(targetInput(), { key: 'Escape' });
    expect(screen.queryByRole('form', { name: /^Point / })).toBeNull();
    expect(screen.getByRole('button', { name: 'Change where it points' })).toHaveFocus();
  });

  it('own server: IPv4 only, 1 or 2 addresses, checked on the client with the API messages', () => {
    renderPod(pod({ host: 'server', records: { '@': { A: ['8.8.8.8'] } } }));
    click('Change where it points');
    expect(screen.getByRole('radio', { name: 'A' })).toBeChecked();
    expect(targetInput().value).toBe('8.8.8.8');
    fireEvent.change(targetInput(), { target: { value: '2606:4700::1111' } });
    click('Save change');
    expect(screen.getByText('Podu supports IPv4 only. Use an A record (IPv4) or a CNAME.')).toBeInTheDocument();
    fireEvent.change(targetInput(), { target: { value: '8.8.8.8, 1.1.1.1, 9.9.9.9' } });
    click('Save change');
    expect(screen.getByText('Use 1 or 2 IPv4 addresses.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an own-server pod with MX keeps its MX (mx left out); switching it to a CNAME host is refused first', async () => {
    fetchMock.mockReturnValue(reply({ status: 'active' }, 200));
    renderPod(pod({ host: 'server', records: { '@': { A: ['8.8.8.8', '1.1.1.1'], MX: [{ priority: 10, host: 'mail.example.com' }] } } }));
    click('Change where it points');
    expect(targetInput().value).toBe('8.8.8.8, 1.1.1.1');
    fireEvent.click(screen.getByRole('radio', { name: 'CNAME' }));
    fireEvent.change(targetInput(), { target: { value: 'cname.vercel-dns.com' } });
    click('Save change');
    expect(screen.getByText('Remove the MX records first: MX records can only sit next to A records, not a CNAME.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'A' }));
    fireEvent.change(targetInput(), { target: { value: '9.9.9.9, 1.1.1.1' } });
    click('Save change');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({ host: 'server', target: '9.9.9.9, 1.1.1.1', txt: [] });
  });

  it('a pod on its own nameservers can switch back to a host', async () => {
    fetchMock.mockReturnValue(reply({ status: 'active' }, 200));
    renderPod(pod({ host: 'ns', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } }));
    click('Point it at a host instead');
    expect(screen.getByRole('radio', { name: 'CNAME' })).toBeChecked();
    expect(targetInput().value).toBe('');
    fireEvent.change(targetInput(), { target: { value: 'alice.netlify.app' } });
    click('Save change');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({ host: 'netlify', target: 'alice.netlify.app', txt: [] });
  });
});

describe('DNS records', () => {
  it('lists each record with its TTL and sync state from the journal', () => {
    const p = pod({ status: 'pending', rawDnsError: 'permanent: Name is held by another pod' });
    renderPod(p, {
      records: [
        { name: 'alice', type: 'CNAME', value: 'cname.vercel-dns.com', sync: { kind: 'refused', reason: 'another pod already uses this name' } },
        { name: '_discord.alice', type: 'TXT', value: 'dh=0abc', sync: { kind: 'waiting' } },
      ],
    });
    const rows = within(within(section('records')).getByRole('table')).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('CNAME');
    expect(rows[0]).toHaveTextContent('5 min');
    expect(rows[0]).toHaveTextContent('Refused: another pod already uses this name');
    expect(rows[1]).toHaveTextContent('Waiting to sync');
  });

  it('lists the shared _vercel values with when they go, and shows the TTL read-only', () => {
    renderPod(pod({ sharedTxt: [{ id: 7, preset: 'vercel', name: '_vercel.podu.dev', value: 'vc-domain-verify=alice.podu.dev,1', expiresAt: '2026-12-03T10:00:00.000Z' }] }));
    const table = within(section('records')).getByRole('table');
    expect(table).toHaveTextContent('_vercel');
    expect(table).toHaveTextContent('Shared · removed 3 Dec 2026');
    expect(section('records')).toHaveTextContent('Every record has a TTL of 5 min.');
    expect(within(section('records')).queryByRole('spinbutton')).toBeNull();
  });

  it('a verification TXT can be edited (same name, new value) and removed; each saves the full list', async () => {
    fetchMock.mockReturnValue(reply({ status: 'active' }, 200));
    renderPod(pod({ records: { '@': { CNAME: 'cname.vercel-dns.com' }, _discord: { TXT: ['dh=0abc'] }, _atproto: { TXT: ['did=did:plc:a'] } } }));
    click('Edit TXT _discord.alice: dh=0abc');
    const form = screen.getByRole('form', { name: 'Edit TXT record _discord.alice' });
    expect(form).toHaveTextContent('_discord.alice.podu.dev');
    fireEvent.change(within(form).getByLabelText('TXT value'), { target: { value: 'zz' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save value' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('A Discord value is dh=');
    fireEvent.change(within(form).getByLabelText('TXT value'), { target: { value: 'dh=1234' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save value' }));
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(sent(0)).toEqual({ host: 'vercel', target: 'cname.vercel-dns.com', txt: [{ preset: 'discord', value: 'dh=1234' }, { preset: 'atproto', value: 'did=did:plc:a' }] });
    click('Remove TXT _atproto.alice: did=did:plc:a');
    click('Remove record'); // a live record: confirm first
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual({ host: 'vercel', target: 'cname.vercel-dns.com', txt: [{ preset: 'discord', value: 'dh=0abc' }] });
    expect(await within(section('records')).findByText('Removed.')).toBeInTheDocument();
  });

  it('records owned by other sections link there instead', () => {
    renderPod(pod({ host: 'server', records: { '@': { A: ['8.8.8.8'], MX: [{ priority: 10, host: 'mx.example.com' }], TXT: ['v=spf1 -all'] } } }));
    const table = within(section('records')).getByRole('table');
    expect(within(table).getByRole('link', { name: 'Change: A alice' })).toHaveAttribute('href', '#point');
    expect(within(table).getByRole('link', { name: 'Email: MX alice' })).toHaveAttribute('href', '#email');
    expect(within(table).getByRole('link', { name: 'Email: TXT alice' })).toHaveAttribute('href', '#email');
  });

  it('reserved pod: the TXT picker offers the `_x` presets and the shared _vercel set; adding sends the TXT list alone', async () => {
    fetchMock.mockReturnValue(reply({ status: 'reserved' }, 200));
    renderPod(pod({ status: 'reserved' }));
    fireEvent.click(within(section('records')).getByRole('button', { name: 'Add TXT record' }));
    const picker = screen.getByLabelText('What is it for?');
    expect(within(picker).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual(['atproto', 'discord', 'ghpages', 'railway', 'codeberg', 'gitlab', 'acme', 'custom', 'vercel-shared']);
    fireEvent.change(picker, { target: { value: 'discord' } });
    expect(screen.getByText('_discord.alice.podu.dev', { selector: 'code' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'dh=0abc' } });
    click('Add record');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({ txt: [{ preset: 'discord', value: 'dh=0abc' }] });
    expect(within(section('records')).getByRole('button', { name: 'Add TXT record' })).toHaveFocus();
  });

  it('the shared _vercel choice posts to the shared set, not the pod', async () => {
    fetchMock.mockReturnValue(reply({ status: 'active', value: 'vc-domain-verify=alice.podu.dev,1a2b' }, 201));
    renderPod(pod({ status: 'reserved' }));
    fireEvent.click(within(section('records')).getByRole('button', { name: 'Add TXT record' }));
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'vercel-shared' } });
    expect(screen.getByText('_vercel.podu.dev', { selector: 'code' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'vc-domain-verify=bob.podu.dev,1' } });
    click('Add record');
    expect(screen.getByRole('alert')).toHaveTextContent('That value is for another domain.');
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'vc-domain-verify=alice.podu.dev,1a2b' } });
    click('Add record');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/pods/alice/shared-txt');
    expect(sent()).toEqual({ preset: 'vercel', value: 'vc-domain-verify=alice.podu.dev,1a2b' });
  });

  it('an identical value twice on a multi-value preset is refused before the API', () => {
    renderPod(pod({ host: 'server', records: { '@': { A: ['8.8.8.8'], TXT: ['google-site-verification=abc'] } } }));
    fireEvent.click(within(section('records')).getByRole('button', { name: 'Add TXT record' }));
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'search-console' } });
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'google-site-verification=abc' } });
    click('Add record');
    expect(screen.getByRole('alert')).toHaveTextContent('That value is already there.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a pod on its own nameservers offers no TXT records', () => {
    renderPod(pod({ host: 'ns', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } }));
    expect(screen.queryByRole('button', { name: 'Add TXT record' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a verification record' })).toBeNull();
    expect(section('verification')).toHaveTextContent('add verification records at your DNS provider');
  });
});

describe('Email (MX) on request', () => {
  const NEEDS_A = "Email (MX) records sit next to A records only. Point this pod at your server's IPv4 address first, then ask.";
  const mx = (priority: number, host: string) => ({ priority, host });
  const plainServer = () => pod({ host: 'server', records: { '@': { A: ['8.8.8.8'] } } });
  const fill = (rows: [string, string][], provider: string, reason: string) => {
    rows.forEach(([prio, host], i) => {
      if (i > 0) click('Add mail server');
      fireEvent.change(screen.getByLabelText(`Priority ${i + 1}`), { target: { value: prio } });
      fireEvent.change(screen.getByLabelText(`Mail server ${i + 1}`), { target: { value: host } });
    });
    fireEvent.change(screen.getByLabelText('Email provider'), { target: { value: provider } });
    fireEvent.change(screen.getByLabelText('What do you need it for?'), { target: { value: reason } });
  };

  it('CNAME, reserved and nameserver pods get the A-records message instead of a form', () => {
    for (const p of [pod(), pod({ status: 'reserved' }), pod({ host: 'ns', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } })]) {
      const r = renderPod(p);
      expect(section('email')).toHaveTextContent(NEEDS_A);
      expect(section('email')).toHaveTextContent('SPF, DMARC and DKIM unlock once MX is approved.');
      expect(screen.queryByRole('button', { name: 'Request email (MX)' })).toBeNull();
      r.unmount();
    }
  });

  it('sends an email request: normalised, trimmed; then a confirmation and a refresh', async () => {
    fetchMock.mockReturnValue(reply({ ok: true }, 201));
    renderPod(plainServer());
    click('Request email (MX)');
    expect(screen.getByLabelText('Priority 1')).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Add MX record' })).toBeNull();
    fill([['10', ' MX.Zoho.eu. '], ['20', 'mx2.zoho.eu']], ' Zoho Mail ', '  Team email for my project ');
    click('Send request');
    expect(await screen.findByText("Request sent. We'll email you when it's decided.")).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/mx-requests');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ podName: 'alice', mailServers: [mx(10, 'mx.zoho.eu'), mx(20, 'mx2.zoho.eu')], provider: 'Zoho Mail', reason: 'Team email for my project' });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('checks the request on the client with the API messages; nothing is sent', () => {
    renderPod(plainServer());
    click('Request email (MX)');
    fill([['10', '203.0.113.5']], 'Zoho Mail', 'Team email for my project');
    click('Send request');
    expect(screen.getByText('An MX record points at a host name, not an IP address.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Mail server 1'), { target: { value: 'mx.example.com' } });
    fireEvent.change(screen.getByLabelText('Priority 1'), { target: { value: '70000' } });
    click('Send request');
    expect(screen.getByText('An MX priority is a whole number from 0 to 65535.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Priority 1'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Email provider'), { target: { value: ' ' } });
    click('Send request');
    expect(screen.getByText('Name your email provider in 2 to 60 characters.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Email provider'), { target: { value: 'Zoho Mail' } });
    fireEvent.change(screen.getByLabelText('What do you need it for?'), { target: { value: 'short' } });
    click('Send request');
    expect(screen.getByText('Tell us why in 10 to 500 characters.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('offers up to 5 mail server rows', () => {
    renderPod(plainServer());
    click('Request email (MX)');
    for (let i = 0; i < 4; i++) click('Add mail server');
    expect(screen.getByLabelText('Mail server 5')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add mail server' })).toBeNull();
    click('Remove mail server 5');
    expect(screen.queryByLabelText('Mail server 5')).toBeNull();
  });

  it('shows the API error inline, e.g. a second open request', async () => {
    fetchMock.mockReturnValue(reply({ error: 'This pod already has an open request.' }, 409));
    renderPod(plainServer());
    click('Request email (MX)');
    fill([['10', 'mx.zoho.eu']], 'Zoho Mail', 'Team email for my project');
    click('Send request');
    expect(await screen.findByText('This pod already has an open request.')).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('Escape closes the request form and returns focus to its button', () => {
    renderPod(plainServer());
    click('Request email (MX)');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByLabelText('Mail server 1')).toBeNull();
    expect(screen.getByRole('button', { name: 'Request email (MX)' })).toHaveFocus();
  });

  it('with an open request: a note, no second form, and the request in the history', () => {
    renderPod(plainServer(), {
      mx: [{ podName: 'alice', mailServers: [mx(10, 'mx.zoho.eu')], provider: 'Zoho Mail', status: 'open', decisionNote: null, createdAt: '2026-11-18T09:00:00.000Z', decidedAt: null }],
    });
    expect(section('email')).toHaveTextContent('Your email (MX) request is open.');
    expect(screen.queryByRole('button', { name: 'Request email (MX)' })).toBeNull();
    const list = within(section('email')).getByRole('list', { name: 'Email requests' });
    expect(list).toHaveTextContent('Zoho Mail: 10 mx.zoho.eu');
    expect(list).toHaveTextContent('Open');
  });

  it('a declined request shows its note; a new one can be sent', () => {
    renderPod(plainServer(), {
      mx: [{ podName: 'alice', mailServers: [mx(10, 'mx.zoho.eu')], provider: 'Zoho Mail', status: 'rejected', decisionNote: 'Brand name.', createdAt: '2026-11-18T09:00:00.000Z', decidedAt: '2026-11-19T09:00:00.000Z' }],
    });
    expect(section('email')).toHaveTextContent('Rejected');
    expect(section('email')).toHaveTextContent('Note: Brand name.');
    expect(screen.getByRole('button', { name: 'Request email (MX)' })).toBeInTheDocument();
  });

  it('approved: the mail servers, Remove MX (PATCH mx []) and the SPF/DMARC/DKIM editor', async () => {
    fetchMock.mockReturnValue(reply({ status: 'active' }, 200));
    renderPod(pod({ host: 'server', records: { '@': { A: ['8.8.8.8', '1.1.1.1'], MX: [mx(10, 'mail.example.com'), mx(20, 'b.example.com')] } } }));
    expect(section('email')).toHaveTextContent('Email is on. Mail goes to 10 mail.example.com, 20 b.example.com.');
    expect(screen.getByRole('button', { name: 'Add SPF, DMARC and DKIM' })).toBeInTheDocument();
    click('Remove MX records');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/pods/alice');
    expect(sent()).toEqual({ host: 'server', target: '8.8.8.8, 1.1.1.1', txt: [], mx: [] });
  });
});

describe('Nameservers', () => {
  it('warns that delegation replaces every other record, and opens the request form', () => {
    renderPod(pod());
    expect(section('nameservers')).toHaveTextContent('Delegation replaces every other record.');
    click('Request own nameservers');
    expect(screen.getByRole('group', { name: 'Your nameservers (2 to 6)' })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an open request replaces the button; a delegated pod may ask for new nameservers', () => {
    const { unmount } = renderPod(pod(), {
      ns: [{ podName: 'alice', nameservers: ['ns1.example.com', 'ns2.example.com'], status: 'open', decisionNote: null, createdAt: '2026-11-18T09:00:00.000Z', decidedAt: null }],
    });
    expect(section('nameservers')).toHaveTextContent('Your nameserver request is open.');
    expect(within(section('nameservers')).getByRole('list', { name: 'Nameserver requests' })).toHaveTextContent('ns1.example.com, ns2.example.com');
    expect(screen.queryByRole('button', { name: /nameservers$/ })).toBeNull();
    unmount();
    renderPod(pod({ host: 'ns', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } }));
    expect(section('nameservers')).toHaveTextContent('This pod uses its own nameservers: ns1.example.com, ns2.example.com.');
    expect(screen.getByRole('button', { name: 'Request new nameservers' })).toBeInTheDocument();
  });
});

describe('Activity', () => {
  const items: PodDetail['activity'] = Array.from({ length: 14 }, (_, i) => ({
    id: 100 - i,
    at: new Date(NOW.getTime() - i * 3_600_000).toISOString(),
    actor: i === 0 ? 'Podu admin' : i === 1 ? 'Podu' : 'You',
    text: i === 0 ? 'Restored.' : i === 1 ? 'Reminder emailed: 7 days left to point it.' : `Updated its records.`,
  }));

  it('newest first with the masked actor and the time; ten lines, then "Show all"', () => {
    renderPod(pod(), { activity: items });
    const list = within(section('activity')).getByRole('list', { name: 'Activity, newest first' });
    const lines = within(list).getAllByRole('listitem');
    expect(lines).toHaveLength(10);
    expect(lines[0]).toHaveTextContent('23 Nov 2026, 10:00 UTC');
    expect(lines[0]).toHaveTextContent('Podu admin · Restored.');
    expect(lines[1]).toHaveTextContent('Podu · Reminder emailed: 7 days left to point it.');
    click('Show all 14');
    expect(within(list).getAllByRole('listitem')).toHaveLength(14);
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  it('empty: says so', () => {
    renderPod(pod());
    expect(section('activity')).toHaveTextContent('Nothing yet.');
  });
});

describe('Public record', () => {
  it('shows what Look up shows and the same record as data, with no register links', () => {
    renderPod(pod(), {
      publicPod: { name: 'alice', owner: 'alice', ownerProvider: 'github', status: 'live', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, claimedAt: '2026-11-01T10:00:00.000Z', lastScan: { at: '2026-11-20T10:00:00.000Z', clean: true }, history: [], verification: [] },
      publicRecord: { name: 'alice', owner: { github: 'alice' }, records: {}, claimed: '2026-11-01' },
    });
    const s = section('public');
    expect(s).toHaveTextContent('This is public. Look up on www.podu.dev shows it to anyone.');
    expect(s).not.toHaveTextContent('This is what Look up shows');
    expect(s).toHaveTextContent('GitHub @alice');
    expect(s).toHaveTextContent('CNAME → cname.vercel-dns.com');
    expect(s).toHaveTextContent('Clean · 20 Nov 2026');
    expect(s).toHaveTextContent('As data');
    expect(s.querySelector('pre')).toHaveTextContent('"github": "alice"');
    expect(s.querySelector('pre')).not.toHaveTextContent('"host"');
    expect(s).not.toHaveTextContent(/register/i);
    expect(within(s).queryAllByRole('link')).toEqual([]);
  });

  it('a GitLab-first owner: the owner line and the data name GitLab', () => {
    renderPod(pod(), {
      owner: { provider: 'gitlab', login: 'alice' },
      publicPod: { name: 'alice', owner: 'alice', ownerProvider: 'gitlab', status: 'live', records: {}, claimedAt: '2026-11-01T10:00:00.000Z', lastScan: null, history: [], verification: [] },
      publicRecord: { name: 'alice', owner: { gitlab: 'alice' }, records: {}, claimed: '2026-11-01' },
    });
    const s = section('public');
    expect(s).toHaveTextContent('GitLab @alice');
    expect(s).not.toHaveTextContent('GitHub');
  });

  it('a taken-down pod: Look up only, no data block', () => {
    renderPod(pod(), {
      publicPod: { name: 'alice', owner: 'alice', ownerProvider: 'github', status: 'taken-down', records: {}, claimedAt: '2026-11-01T10:00:00.000Z', lastScan: null, history: [], verification: [] },
      publicRecord: null,
    });
    const s = section('public');
    expect(s).toHaveTextContent('Taken down');
    expect(s.querySelector('pre')).toBeNull();
  });
});

describe('Danger zone: release with typed confirmation', () => {
  const dialog = () => screen.getByRole('alertdialog', { name: 'Release alice?' });
  const confirm = () => within(dialog()).getByRole('button', { name: 'Release alice' });

  it('asks for the pod name in a dialog (never window.confirm); the button unlocks on the exact name; it DELETEs and goes to My Pods', async () => {
    const confirmSpy = vi.fn();
    vi.stubGlobal('confirm', confirmSpy);
    fetchMock.mockReturnValue(reply({ ok: true }, 200));
    renderPod(pod());
    expect(within(section('danger')).getByRole('heading', { level: 2 })).toHaveTextContent('Danger zone');
    click('Release alice');
    const input = within(dialog()).getByLabelText('Type alice to confirm');
    expect(input).toHaveFocus();
    expect(dialog()).toHaveTextContent('This removes its records and frees alice.podu.dev for anyone to claim.');
    fireEvent.change(input, { target: { value: 'alic' } });
    expect(confirm()).toBeDisabled();
    fireEvent.change(input, { target: { value: ' alice ' } });
    expect(confirm()).toBeEnabled();
    fireEvent.click(confirm());
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/pods'));
    expect(fetchMock).toHaveBeenCalledWith('/api/pods/alice', { method: 'DELETE' });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('a 202 says it is being released and refreshes into the read-only state', async () => {
    fetchMock.mockReturnValue(reply({ ok: true, status: 'deleting' }, 202));
    renderPod(pod());
    click('Release alice');
    fireEvent.change(within(dialog()).getByLabelText('Type alice to confirm'), { target: { value: 'alice' } });
    fireEvent.click(confirm());
    expect(await within(section('danger')).findByText(/Releasing… We're removing its DNS records/)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('Cancel and Escape close without a request; focus returns to the button', async () => {
    renderPod(pod());
    click('Release alice');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Release alice' })).toHaveFocus());
    click('Release alice');
    fireEvent.keyDown(within(dialog()).getByLabelText('Type alice to confirm'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the API error in the dialog and stays', async () => {
    fetchMock.mockReturnValue(reply({ error: 'This pod was taken down. Contact abuse@podu.dev.' }, 403));
    renderPod(pod());
    click('Release alice');
    fireEvent.change(within(dialog()).getByLabelText('Type alice to confirm'), { target: { value: 'alice' } });
    fireEvent.click(confirm());
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('This pod was taken down. Contact abuse@podu.dev.');
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('Copy address', () => {
  it('copies the full address and says so', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    renderPod(pod());
    click('Copy address');
    expect(await screen.findByText('Copied.')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith('alice.podu.dev');
  });
});

describe('Overview: safety scan', () => {
  const at = '2026-11-23T07:00:00.000Z';
  it('not flagged reads Clean, flagged reads Flagged, never scanned says so', () => {
    const { unmount } = renderPod(pod({ lastCheck: { at, reaches: true, resolves: true, flagged: false } }));
    expect(section('overview')).toHaveTextContent('Safety scanClean');
    unmount();
    const r2 = renderPod(pod({ lastCheck: { at, reaches: true, resolves: true, flagged: true } }));
    expect(section('overview')).toHaveTextContent('Safety scanFlagged');
    r2.unmount();
    renderPod(pod({ lastCheck: null }));
    expect(section('overview')).toHaveTextContent('Safety scanNot scanned yet');
  });
});
