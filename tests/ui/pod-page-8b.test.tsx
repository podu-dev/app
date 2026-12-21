/**
 * The pod page: the request confirmation survives the refresh, the host picker cards, the jump
 * list, the head line and the panels per lifecycle state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import type { PodDetail } from '@/lib/pods/detail';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, replace: vi.fn() }), usePathname: () => '/pods/alice' }));

const { PodDetailView } = await import('@/app/(dash)/pods/[name]/_components/pod-detail');
const { REQUEST_SENT } = await import('@/app/(dash)/pods/[name]/_components/pod-forms');
const { NOW, OPEN_REQUESTS, detailOf, pod, reply, renderPod, section } = await import('./pod-page-helpers');

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  refresh.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const server = () => pod({ host: 'server', records: { '@': { A: ['8.8.8.8'] } } });
const rerenderWith = (r: ReturnType<typeof renderPod>, p: ReturnType<typeof pod>, over: Partial<PodDetail>) =>
  r.rerender(<PodDetailView detail={detailOf(p, over)} login="alice" now={NOW} siteUrl="https://www.podu.dev" availability={OPEN_REQUESTS} />);

describe('a sent request stays confirmed after the refresh brings the open request in', () => {
  it('Email (MX): "Request sent" stays, takes focus, and replaces the open-request note', async () => {
    fetchMock.mockReturnValue(reply({ ok: true }, 201));
    const p = server();
    const r = renderPod(p);
    click('Request email (MX)');
    fireEvent.change(screen.getByLabelText('Mail server 1'), { target: { value: 'mx.zoho.eu' } });
    fireEvent.change(screen.getByLabelText('Email provider'), { target: { value: 'Zoho Mail' } });
    fireEvent.change(screen.getByLabelText('What do you need it for?'), { target: { value: 'Team email for my project' } });
    click('Send request');
    const note = await within(section('email')).findByText(REQUEST_SENT);
    expect(note.closest('[role="status"]')).not.toBeNull();
    expect(note.closest('[tabindex="-1"]')).toHaveFocus();
    expect(refresh).toHaveBeenCalledTimes(1);
    // What router.refresh() brings: the same page, now with the open request.
    rerenderWith(r, p, { mx: [{ podName: 'alice', mailServers: [{ priority: 10, host: 'mx.zoho.eu' }], provider: 'Zoho Mail', status: 'open', decisionNote: null, createdAt: NOW.toISOString(), decidedAt: null }] });
    expect(within(section('email')).getByText(REQUEST_SENT)).toBeInTheDocument();
    expect(section('email')).not.toHaveTextContent('Your email (MX) request is open.');
    expect(within(section('email')).getByRole('list', { name: 'Email requests' })).toHaveTextContent('Open');
  });

  it('Nameservers: the same, with the request listed under it', async () => {
    fetchMock.mockReturnValue(reply({ ok: true }, 201));
    const p = pod();
    const r = renderPod(p);
    click('Request own nameservers');
    fireEvent.change(screen.getByLabelText('Nameserver 1'), { target: { value: 'ns1.example.com' } });
    fireEvent.change(screen.getByLabelText('Nameserver 2'), { target: { value: 'ns2.example.com' } });
    fireEvent.change(screen.getByLabelText('What do you need it for?'), { target: { value: 'I run my own DNS for this' } });
    click('Send request');
    expect(await within(section('nameservers')).findByText(REQUEST_SENT)).toBeInTheDocument();
    rerenderWith(r, p, { ns: [{ podName: 'alice', nameservers: ['ns1.example.com', 'ns2.example.com'], status: 'open', decisionNote: null, createdAt: NOW.toISOString(), decidedAt: null }] });
    expect(within(section('nameservers')).getByText(REQUEST_SENT)).toBeInTheDocument();
    expect(section('nameservers')).not.toHaveTextContent('Your nameserver request is open.');
    expect(screen.queryByRole('button', { name: /nameservers$/ })).toBeNull();
  });

  it('without a send on this page, an open request shows the open note', () => {
    renderPod(pod(), { ns: [{ podName: 'alice', nameservers: ['ns1.example.com', 'ns2.example.com'], status: 'open', decisionNote: null, createdAt: NOW.toISOString(), decidedAt: null }] });
    expect(section('nameservers')).toHaveTextContent('Your nameserver request is open.');
    expect(within(section('nameservers')).queryByText(REQUEST_SENT)).toBeNull();
  });
});

describe('Point it: record type', () => {
  it('two label cards with a real radio inside, CNAME and A, each named by its type; a click on the card picks it', () => {
    renderPod(pod({ status: 'reserved' }));
    const group = screen.getByRole('group', { name: 'Record type' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('value'))).toEqual(['CNAME', 'A']);
    expect(radios.map((r) => r.getAttribute('name'))).toEqual([radios[0].getAttribute('name'), radios[0].getAttribute('name')]);
    for (const r of radios) expect(r.closest('label')).not.toBeNull();
    const cname = within(group).getByRole('radio', { name: 'CNAME' });
    const a = within(group).getByRole('radio', { name: 'A' });
    expect(cname).toBeChecked();
    expect(cname).toHaveAccessibleDescription('A host name your host gives you');
    expect(a).toHaveAccessibleDescription('IPv4 address, up to 2, comma separated');
    expect(screen.getByLabelText('CNAME target')).toBeInTheDocument();
    fireEvent.click(a.closest('label')!);
    expect(a).toBeChecked();
    expect(screen.getByLabelText("Your server's public IPv4 address")).toHaveAttribute('placeholder', '203.0.113.10');
    expect(screen.queryByRole('group', { name: 'Where does your project live?' })).toBeNull();
  });

  it('names the host the CNAME value shows and links its guide; an unknown value gets the general hint and the guides index', () => {
    renderPod(pod({ status: 'reserved' }));
    const input = screen.getByLabelText('CNAME target');
    const hint = () => document.getElementById(input.getAttribute('aria-describedby')!.split(' ')[0])!;
    expect(hint()).toHaveTextContent('Add this pod as a custom domain at your host first, then paste the address it gives you for a CNAME.');
    expect(within(hint()).getByRole('link')).toHaveAttribute('href', 'https://www.podu.dev/guides');
    expect(hint()).toHaveAttribute('aria-live', 'polite');
    fireEvent.change(input, { target: { value: 'myproject.pages.dev' } });
    expect(hint()).toHaveTextContent('Looks like Cloudflare Pages.');
    expect(hint()).toHaveTextContent('Your project’s .pages.dev address.');
    const link = within(hint()).getByRole('link', { name: 'Step-by-step guide for Cloudflare Pages (opens in a new tab)' });
    expect(link).toHaveAttribute('href', 'https://www.podu.dev/guides/cloudflare-pages');
    expect(link).toHaveAttribute('target', '_blank');
    fireEvent.change(input, { target: { value: 'pages.dev.evil.com' } });
    expect(hint()).not.toHaveTextContent('Looks like');
    expect(within(hint()).getByRole('link')).toHaveAttribute('href', 'https://www.podu.dev/guides');
    fireEvent.click(screen.getByRole('radio', { name: 'A' }));
    expect(hint()).toHaveTextContent('One public IPv4 address, or two separated by a comma.');
    expect(within(hint()).getByRole('link')).toHaveAttribute('href', 'https://www.podu.dev/guides/own-server');
  });

  it('an existing pod opens on its record type with its value: A for an own server, CNAME for any other host, other included', () => {
    const { unmount } = renderPod(server());
    click('Change where it points');
    expect(screen.getByRole('radio', { name: 'A' })).toBeChecked();
    expect(screen.getByLabelText("Your server's public IPv4 address")).toHaveValue('8.8.8.8');
    unmount();
    renderPod(pod({ host: 'other', records: { '@': { CNAME: 'my.example.com' } } }));
    expect(section('overview')).toHaveTextContent('CNAME · Other host');
    expect(section('overview')).not.toHaveTextContent('provides the certificate');
    click('Change where it points');
    expect(screen.getByRole('radio', { name: 'CNAME' })).toBeChecked();
    expect(screen.getByLabelText('CNAME target')).toHaveValue('my.example.com');
  });

  it('the submit sits with the note in the panel foot; a pointed pod keeps Cancel next to Save change', () => {
    const { unmount } = renderPod(pod({ status: 'reserved' }));
    const form = screen.getByRole('form', { name: 'Point alice.podu.dev' });
    expect(form).toHaveTextContent('You can change the host later. Old records are replaced, not stacked.');
    expect(within(form).getByRole('button', { name: 'Point alice' })).toHaveAttribute('type', 'submit');
    unmount();
    renderPod(pod());
    click('Change where it points');
    const edit = screen.getByRole('form', { name: 'Point alice.podu.dev' });
    expect(within(edit).getAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'Save change']);
  });
});

describe('Shared _vercel tick', () => {
  it('is a real checkbox inside its label card, named by the label the guides quote', () => {
    renderPod(pod());
    const box = screen.getByRole('checkbox', { name: 'Vercel asks for a TXT record on _vercel.podu.dev' });
    expect(box.closest('label')).not.toBeNull();
  });
});

describe('Head and panels per lifecycle state', () => {
  const ALL = ['Overview', 'Point it', 'DNS records', 'Email', 'Nameservers', 'Verification', 'Activity', 'Public record', 'Danger zone'];
  const noJump = () => expect(screen.queryByRole('navigation', { name: 'Sections of this page' })).toBeNull();
  const head = () => screen.getByRole('heading', { level: 1 }).parentElement!;
  const h2s = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

  it.each([
    ['reserved', pod({ status: 'reserved' }), 'Reserved', '13 days left · Point it by 6 Dec 2026. Claimed 1 Nov 2026.'],
    ['setting-up', pod({ status: 'pending' }), 'Setting up', /^Claimed 1 Nov 2026( · .+)?$/],
    ['live', pod({ lastCheck: { at: '2026-11-23T09:00:00.000Z', reaches: true, resolves: true } }), 'Live', /^Claimed 1 Nov 2026( · .+)?$/],
    ['not-reaching', pod({ status: 'broken' }), 'Not reaching site', /^Claimed 1 Nov 2026( · .+)?$/],
    ['needs-attention', pod({ status: 'pending', rawDnsError: 'permanent: Protected name' }), 'Needs attention', /^Claimed 1 Nov 2026( · .+)?$/],
  ])('%s: the address is the h1, then the state word and the line; every section as an h2 (Point it inside Overview once pointed)', (key, p, badge, line) => {
    expect(p.state.key).toBe(key);
    renderPod(p);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^alice\.podu\.dev$/);
    expect(within(head()).getByText(badge, { exact: true })).toBeInTheDocument();
    expect(within(head()).getByText(line)).toBeInTheDocument();
    noJump();
    expect(h2s()).toEqual(ALL.filter((t) => t !== (key === 'reserved' ? 'Overview' : 'Point it')));
    expect(screen.getByRole('complementary', { name: 'Activity and public record' })).toContainElement(section('activity'));
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  });

  it('suspended: overview, activity and public record as panels; no forms, no danger zone', () => {
    renderPod(pod({ status: 'suspended' }));
    noJump();
    expect(h2s()).toEqual(['Overview', 'Activity', 'Public record']);
    expect(within(head()).getByText('Taken down', { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('deleting: overview and activity only', () => {
    renderPod(pod({ status: 'deleting' }));
    noJump();
    expect(h2s()).toEqual(['Overview', 'Activity']);
    expect(within(head()).getByText('Releasing…', { exact: true })).toBeInTheDocument();
  });

  it('needs-attention: the refused record says why in the records table', () => {
    renderPod(pod({ status: 'pending', rawDnsError: 'permanent: Protected name' }), {
      records: [{ name: 'alice', type: 'CNAME', value: 'cname.vercel-dns.com', sync: { kind: 'refused', reason: 'this name is kept for Podu itself' } }],
    });
    const row = within(within(section('records')).getByRole('table')).getAllByRole('row')[1];
    expect(row).toHaveTextContent('Refused: this name is kept for Podu itself');
    expect(row).toHaveTextContent('TTL 5 min');
  });

  it('a 63-character name and a long TXT value are shown whole (no truncation)', () => {
    const long = 'my-very-long-project-name-that-uses-all-sixty-three-chars-ok12x';
    const value = `v=DKIM1; k=rsa; p=${'A'.repeat(380)}`;
    renderPod(pod({ name: long, host: 'server', records: { '@': { A: ['8.8.8.8'], TXT: [value] } } }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(`${long}.podu.dev`);
    expect(within(section('records')).getByText(value)).toBeInTheDocument();
  });
});

describe('TXT picker: the name is a read-only chip', () => {
  it('shows the name the preset sets in a code chip, never in a field', () => {
    renderPod(pod({ status: 'reserved' }));
    fireEvent.click(within(section('records')).getByRole('button', { name: 'Add TXT record' }));
    const form = screen.getByRole('form', { name: 'Add a TXT record' });
    fireEvent.change(within(form).getByLabelText('What is it for?'), { target: { value: 'atproto' } });
    expect(within(form).getByText('_atproto.alice.podu.dev', { selector: 'code' })).toBeInTheDocument();
    expect(within(form).getAllByRole('textbox')).toHaveLength(1);
    expect(within(form).getByLabelText('What is it for?')).toHaveAccessibleDescription(/TXT name, set by what it is for: _atproto\.alice\.podu\.dev/);
  });
});
