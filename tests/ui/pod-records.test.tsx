import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import type { MyPod } from '@/lib/pods/queries';
import { buildEditRecords, buildUnpointedRecords, MAX_TXT_NAMES, TXT_AT_NEEDS_A, TXT_AT_NEEDS_POINT, type PodRecords } from '@/lib/pods/records';
import { CUSTOM_NAME_HELP, GHPAGES_NEEDS_GITHUB, PICK_DKIM, PICK_DMARC, PICK_SELECTOR, PODU_NAME, SPF_AT_ONLY, txtRows } from '@/lib/pods/txt-presets';
import { CUSTOM_UNDERSCORE_HELP } from '@/app/(dash)/pods/[name]/_components/txt-form';

const CTX = { login: 'alice', podName: 'alice' };

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }), usePathname: () => '/pods/alice' }));

const { pod: basePod, renderPod, section, targetInput } = await import('./pod-page-helpers');

const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

const MX = [{ priority: 10, host: 'mx.example.com' }];
// Validation needs public addresses, so the A record is a public resolver's (documentation addresses are refused).
const FULL: PodRecords = {
  '@': { A: ['8.8.8.8'], MX, TXT: ['google-site-verification=abc', 'v=spf1 include:example.com ~all'] },
  _atproto: { TXT: ['did=did:plc:abc'] },
  _dmarc: { TXT: ['v=DMARC1; p=none'] },
  's1._domainkey': { TXT: ['v=DKIM1; k=rsa; p=MIGf'] },
  's2._domainkey': { CNAME: 's2.dkim.example.net' },
};

const pod = (over: Partial<MyPod> = {}): MyPod => basePod({ host: 'server', records: FULL, ...over, txt: over.txt ?? txtRows(over.records ?? FULL, 'alice') });
const show = (p: MyPod, login = 'alice') => renderPod(p, {}, login);
const openPicker = () => fireEvent.click(within(section('records')).getByRole('button', { name: 'Add TXT record' }));

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(() => reply({ status: 'active' }, 200));
  vi.stubGlobal('fetch', fetchMock);
  refresh.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const sent = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body);

describe('Pod page edits keep every stored record kind', () => {
  it('a save with no changes sends every TXT (pod name, SPF, _x, _dmarc, DKIM) and the DKIM CNAME, and builds the same records', async () => {
    show(pod(), '');
    click('Change where it points');
    click('Save change');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const body = sent();
    expect(body).toEqual({
      host: 'server',
      target: '8.8.8.8',
      txt: [
        { preset: 'search-console', value: 'google-site-verification=abc' },
        { preset: 'spf', value: 'v=spf1 include:example.com ~all' },
        { preset: 'atproto', value: 'did=did:plc:abc' },
        { preset: 'dmarc', value: 'v=DMARC1; p=none' },
        { preset: 'dkim', selector: 's1', value: 'v=DKIM1; k=rsa; p=MIGf' },
      ],
      dkimCname: [{ selector: 's2', target: 's2.dkim.example.net' }],
    });
    expect(buildEditRecords(body, MX, CTX)).toEqual({ ok: true, records: FULL });
  });

  it('adding a TXT record by what it is for keeps the others too', async () => {
    show(pod(), 'alice');
    openPicker();
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'discord' } });
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'dh=1' } });
    click('Add record');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const body = sent();
    expect(body.txt.at(-1)).toEqual({ preset: 'discord', value: 'dh=1' });
    expect(body.dkimCname).toEqual([{ selector: 's2', target: 's2.dkim.example.net' }]);
    const built = buildEditRecords(body, MX, CTX);
    expect(built).toEqual({ ok: true, records: { ...FULL, _discord: { TXT: ['dh=1'] } } });
  });
});

describe('Add TXT record: "What is it for?" picker', () => {
  const options = () => within(screen.getByLabelText('What is it for?')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
  const vercelHost = () => pod({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } } });

  it('the name is set by the preset and shown read-only; there is no name field', () => {
    show(vercelHost(), 'Alice');
    openPicker();
    expect(screen.queryByRole('textbox', { name: /TXT name/ })).toBeNull();
    const chip = () => screen.getByText(/podu\.dev$/, { selector: 'code' });
    expect(chip()).toHaveTextContent('_atproto.alice.podu.dev');
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'ghpages' } });
    expect(chip()).toHaveTextContent('_github-pages-challenge-alice.alice.podu.dev');
    expect(screen.getByLabelText('TXT value')).toHaveAttribute('placeholder', 'The value GitHub shows');
  });

  it('a CNAME pod is offered the presets under the pod only; an A pod also the pod-name ones and Fly.io; both the shared _vercel set; email presets stay in the Email section', () => {
    const r = show(vercelHost(), 'alice');
    openPicker();
    expect(options()).toEqual(['atproto', 'discord', 'ghpages', 'railway', 'codeberg', 'gitlab', 'acme', 'custom', 'vercel-shared']);
    r.unmount();
    show(pod(), 'alice');
    openPicker();
    expect(options()).toEqual(['atproto', 'discord', 'ghpages', 'railway', 'codeberg', 'gitlab', 'fly', 'acme', 'search-console', 'replit', 'zoho', 'at-other', 'custom', 'vercel-shared']);
  });

  it('without a linked GitHub account GitHub Pages is offered but says why it cannot be added, shows no name and sends nothing', () => {
    show(vercelHost(), '');
    openPicker();
    expect(options()).toContain('ghpages');
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'ghpages' } });
    expect(screen.queryByText(/_github-pages-challenge-/)).toBeNull();
    expect(screen.getByText(GHPAGES_NEEDS_GITHUB)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'abc123' } });
    click('Add record');
    expect(screen.getByRole('alert')).toHaveTextContent(GHPAGES_NEEDS_GITHUB);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a value the preset refuses shows the API message and sends nothing', () => {
    show(vercelHost(), 'alice');
    openPicker();
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'codeberg' } });
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'https://github.com/a/b.git' } });
    click('Add record');
    expect(screen.getByRole('alert')).toHaveTextContent('Use the HTTPS clone address of your Codeberg repository');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a second value for a single-value preset is refused', () => {
    show(pod(), 'alice');
    openPicker();
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'did=did:plc:other' } });
    click('Add record');
    expect(screen.getByRole('alert')).toHaveTextContent('Only one Bluesky handle record is allowed on a pod.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Add TXT record: Custom TXT record', () => {
  const vercelHost = () => pod({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
  const nameField = () => screen.getByRole('textbox', { name: 'TXT name' });
  const pickCustom = () => {
    openPicker();
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'custom' } });
  };
  const fill = (name: string, value: string) => {
    fireEvent.change(nameField(), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value } });
    click('Add record');
  };
  const add = (name: string, value: string) => {
    pickCustom();
    fill(name, value);
  };

  it('shows a typed name field only for the custom choice, with the help text and the full name as it is typed', () => {
    show(vercelHost(), 'alice');
    openPicker();
    expect(screen.queryByRole('textbox', { name: 'TXT name' })).toBeNull();
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'custom' } });
    const input = nameField();
    expect(input).toHaveAttribute('autocapitalize', 'off');
    expect(input).toHaveAttribute('spellcheck', 'false');
    expect(input).not.toHaveAttribute('aria-invalid');
    // A CNAME pod: the help offers only underscore names (no @), then says why.
    expect(input).toHaveAccessibleDescription(expect.stringContaining(CUSTOM_UNDERSCORE_HELP));
    expect(screen.queryByText('TXT name, set by what it is for:')).toBeNull();
    fireEvent.change(input, { target: { value: ' _MyService ' } });
    expect(screen.getByText(/podu\.dev$/, { selector: 'code' })).toHaveTextContent('_myservice.alice.podu.dev');
    expect(screen.getByLabelText('TXT value')).toHaveAttribute('placeholder', 'The value the service shows');
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'discord' } });
    expect(screen.queryByRole('textbox', { name: 'TXT name' })).toBeNull();
  });

  it('saves a typed _MyService as _myservice in the PATCH body, keeping the other records', async () => {
    show(pod(), 'alice');
    add(' _MyService ', ' token=1 ');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const body = sent();
    expect(body.txt.at(-1)).toEqual({ preset: 'custom', name: '_myservice', value: 'token=1' });
    expect(body.dkimCname).toEqual([{ selector: 's2', target: 's2.dkim.example.net' }]);
    expect(buildEditRecords(body, MX, CTX)).toEqual({ ok: true, records: { ...FULL, _myservice: { TXT: ['token=1'] } } });
  });

  it('a custom @ on an own-server pod is a value on the pod name', async () => {
    show(pod({ records: { '@': { A: ['8.8.8.8'] } } }), 'alice');
    add('@', 'my-service=1');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'custom', name: '@', value: 'my-service=1' }] });
  });

  it.each([
    ['myservice', 'token=1', CUSTOM_NAME_HELP],
    ['_a.b', 'token=1', CUSTOM_NAME_HELP],
    ['*', 'token=1', CUSTOM_NAME_HELP],
    ['', 'token=1', CUSTOM_NAME_HELP],
    ['_psl', 'token=1', PODU_NAME],
    ['_vercel', 'token=1', PODU_NAME],
    ['_dmarc', 'v=DMARC1; p=none', PICK_DMARC],
    ['s1._domainkey', 'v=DKIM1; p=x', PICK_DKIM],
  ])('the name %j is refused on the name field with the API message; nothing is sent', (name, value, message) => {
    show(vercelHost(), 'alice');
    add(name, value);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(nameField().getAttribute('aria-describedby')).toContain(alert.id);
    expect(screen.getByLabelText('TXT value')).not.toHaveAttribute('aria-invalid');
    expect(fetchMock).not.toHaveBeenCalled();
    const api = buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt: [{ preset: 'custom', name, value }] }, [], CTX);
    expect(api).toEqual({ ok: false, error: message });
  });

  it('on a CNAME pod the help says @ is not available, and a typed @ is refused with that text', () => {
    show(vercelHost(), 'alice');
    pickCustom();
    expect(nameField()).toHaveAccessibleDescription(expect.stringContaining(TXT_AT_NEEDS_A));
    expect(nameField()).not.toHaveAccessibleDescription(expect.stringContaining('Use @'));
    fill('@', 'x=1');
    expect(screen.getByRole('alert')).toHaveTextContent(TXT_AT_NEEDS_A);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('on a reserved pod the help says to point it first, and a typed @ is refused with the API message', () => {
    show(pod({ status: 'reserved', host: null, records: {} }), 'alice');
    pickCustom();
    expect(nameField()).toHaveAccessibleDescription(expect.stringContaining(TXT_AT_NEEDS_POINT));
    expect(nameField()).not.toHaveAccessibleDescription(expect.stringContaining('Use @'));
    fill('@', 'x=1');
    expect(screen.getByRole('alert')).toHaveTextContent(TXT_AT_NEEDS_POINT);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(buildUnpointedRecords({ txt: [{ preset: 'custom', name: '@', value: 'x=1' }] }, CTX)).toEqual({ ok: false, error: TXT_AT_NEEDS_POINT });
  });

  it('on an own-server pod the help offers @ with no warning', () => {
    show(pod({ records: { '@': { A: ['8.8.8.8'] } } }), 'alice');
    pickCustom();
    expect(nameField()).toHaveAccessibleDescription(CUSTOM_NAME_HELP);
  });

  it.each([
    ['_myservice', 'v=spf1 -all'],
    ['@', 'v=spf1 -all'],
    ['_myservice', 'v=DMARC1; p=none'],
    ['_mta-sts', 'v=STSv1; id=1'],
  ])('without approved MX, %j with %j is refused with the email message; nothing is sent', (name, value) => {
    show(pod({ records: { '@': { A: ['8.8.8.8'] } } }), 'alice');
    add(name, value);
    expect(screen.getByRole('alert')).toHaveTextContent(EMAIL_AUTH_NEEDS_MX);
    expect(fetchMock).not.toHaveBeenCalled();
    const api = buildEditRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'custom', name, value }] }, [], CTX);
    expect(api).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX });
  });

  it('with approved MX, SPF on an underscore name says it goes on the pod name', () => {
    show(pod({ records: { '@': { A: ['8.8.8.8'], MX } } }), 'alice');
    add('_myservice', 'v=spf1 -all');
    expect(screen.getByRole('alert')).toHaveTextContent(SPF_AT_ONLY);
    expect(screen.getByLabelText('TXT value')).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it(`a ${MAX_TXT_NAMES + 1}th underscore name is refused with the API message`, () => {
    const records: PodRecords = { '@': { CNAME: 'cname.vercel-dns.com' } };
    for (const l of ['_a', '_b', '_c', '_d', '_e']) records[l] = { TXT: ['x=1'] };
    show(pod({ host: 'vercel', records }), 'alice');
    add('_f', 'x=1');
    expect(screen.getByRole('alert')).toHaveTextContent(`A pod can have at most ${MAX_TXT_NAMES} TXT names.`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a custom record is listed under its name and can be removed from its row', async () => {
    show(pod({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' }, _myservice: { TXT: ['token=1'] } } }), 'alice');
    const rows = within(within(section('records')).getByRole('table')).getAllByRole('row').map((r) => r.textContent ?? '');
    expect(rows.some((r) => r.startsWith('TXT_myservice.alicetoken=1'))).toBe(true);
    expect(within(section('verification')).getByText('Custom TXT record')).toBeInTheDocument();
    click('Remove TXT _myservice.alice: token=1');
    click('Remove record');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({ host: 'vercel', target: 'cname.vercel-dns.com', txt: [] });
  });

  it('switching a pod with a custom record on @ to a CNAME host says to remove it first', () => {
    show(pod({ records: { '@': { A: ['8.8.8.8'], TXT: ['my-service=1'] } }, txt: [{ preset: 'custom', name: '@', value: 'my-service=1' }] }), 'alice');
    click('Change where it points');
    fireEvent.click(screen.getByRole('radio', { name: 'CNAME' }));
    expect(screen.getByRole('alert')).toHaveTextContent(TXT_SWITCH);
  });
});

const { TXT_SWITCH, EMAIL_AUTH_NEEDS_MX, MAX_AT_TXT, MAX_DKIM } = await import('@/lib/pods/records');
const { SPF_MSG } = await import('@/app/(dash)/pods/[name]/_components/email-auth-form');
const { MX_REMOVE_WARNING } = await import('@/app/(dash)/pods/[name]/_components/pod-forms');
const { SHARED_ADDED, SHARED_PENDING, SHARED_REMOVE_PENDING, SHARED_FULL } = await import('@/app/(dash)/pods/[name]/_components/shared-verification');

const vercelPod = () => pod({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
const nsPod = () => pod({ host: 'ns', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } });
const plainServer = (at?: string[]) => pod({ records: { '@': { A: ['8.8.8.8'], ...(at ? { TXT: at } : {}) } } });

describe('Pod page record list', () => {
  it('lists TXT on the pod name, the email-auth records and the DKIM CNAME, each in one row', () => {
    show(pod(), '');
    const rows = within(within(section('records')).getByRole('table')).getAllByRole('row').map((r) => r.textContent ?? '');
    for (const [type, name, value] of [
      ['TXT', 'alice', 'google-site-verification=abc'],
      ['TXT', 'alice', 'v=spf1 include:example.com ~all'],
      ['TXT', '_dmarc.alice', 'v=DMARC1; p=none'],
      ['TXT', 's1._domainkey.alice', 'v=DKIM1; k=rsa; p=MIGf'],
      ['CNAME', 's2._domainkey.alice', 's2.dkim.example.net'],
    ]) {
      expect(rows.some((r) => r.startsWith(`${type}${name}${value}`)), `${type} ${name}`).toBe(true);
    }
  });
});

describe('TXT on the pod name (the picker and the rows)', () => {
  const choose = (preset: string, value: string) => {
    openPicker();
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: preset } });
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value } });
    click('Add record');
  };

  it('is offered for an own-server pod, not for a CNAME pod; a nameserver pod has no picker', () => {
    const options = () => within(screen.getByLabelText('What is it for?')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    const r = show(plainServer(['a=1']), '');
    openPicker();
    expect(options()).toEqual(expect.arrayContaining(['search-console', 'replit', 'zoho', 'at-other']));
    r.unmount();
    const v = show(vercelPod(), '');
    openPicker();
    expect(options()).not.toContain('at-other');
    v.unmount();
    show(nsPod(), '');
    expect(within(section('records')).queryByRole('button', { name: 'Add TXT record' })).toBeNull();
  });

  it('SPF is not in the picker and counts toward the limit of values on the pod name', () => {
    show(pod({ records: { ...FULL, '@': { ...FULL['@'], TXT: ['a=1', 'b=2', 'c=3', 'd=4', 'v=spf1 include:example.com ~all'] } } }), '');
    openPicker();
    const options = within(screen.getByLabelText('What is it for?')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(options).not.toContain('spf');
    fireEvent.change(screen.getByLabelText('What is it for?'), { target: { value: 'at-other' } });
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'e=5' } });
    click('Add record');
    expect(screen.getByRole('alert')).toHaveTextContent(`Use 1 to ${MAX_AT_TXT} TXT values on the pod name.`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('adds a value as an "@" entry and removes one by its row; each PATCH carries the rest', async () => {
    show(plainServer(['a=1', 'b=2']), '');
    choose('search-console', '  google-site-verification=xyz ');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(sent(0)).toEqual({
      host: 'server',
      target: '8.8.8.8',
      txt: [
        { preset: 'at-other', value: 'a=1' },
        { preset: 'at-other', value: 'b=2' },
        { preset: 'search-console', value: 'google-site-verification=xyz' },
      ],
    });
    click('Remove TXT alice: a=1');
    click('Remove record'); // a live record: confirm first
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'at-other', value: 'b=2' }] });
  });

  it('an SPF value through "another service" is refused with the preset message; without MX the API message', () => {
    show(plainServer(), '');
    choose('at-other', 'v=spf1 -all');
    expect(screen.getByRole('alert')).toHaveTextContent('For an SPF record, pick SPF (email).');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(EMAIL_AUTH_NEEDS_MX).toMatch(/approved email \(MX\)/);
  });

  it('switching a pod with TXT on its name to a CNAME host says to remove them first, before Save; nothing is sent', () => {
    show(plainServer(['a=1']), '');
    click('Change where it points');
    fireEvent.click(screen.getByRole('radio', { name: 'CNAME' }));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(TXT_SWITCH);
    expect(screen.getByRole('group', { name: 'Record type' }).getAttribute('aria-describedby')).toBe(alert.id);
    fireEvent.change(targetInput(), { target: { value: 'cname.vercel-dns.com' } });
    click('Save change');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'CNAME' })).toHaveFocus();
    expect(screen.getAllByText(TXT_SWITCH)).toHaveLength(1);
    fireEvent.click(screen.getByRole('radio', { name: 'A' }));
    expect(screen.queryByText(TXT_SWITCH)).toBeNull();
  });

  it('a pod without TXT on its name switches to a CNAME host with no warning', async () => {
    show(plainServer(), '');
    click('Change where it points');
    fireEvent.click(screen.getByRole('radio', { name: 'CNAME' }));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(targetInput(), { target: { value: 'cname.vercel-dns.com' } });
    click('Save change');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({ host: 'vercel', target: 'cname.vercel-dns.com', txt: [] });
  });
});

describe('Email authentication (SPF, DMARC, DKIM)', () => {
  const form = () => screen.queryByRole('form', { name: 'Email authentication' });

  it('is shown only when the pod has approved MX records', () => {
    for (const p of [plainServer(), vercelPod()]) {
      const r = show(p, '');
      expect(screen.queryByRole('button', { name: /SPF, DMARC and DKIM/ })).toBeNull();
      expect(form()).toBeNull();
      expect(screen.queryByLabelText(/^SPF/)).toBeNull();
      r.unmount();
    }
    show(pod(), '');
    click(/(Edit|Add) SPF, DMARC and DKIM/);
    expect(form()).toBeInTheDocument();
  });

  it('starts with the current SPF, DMARC and DKIM keys (TXT and CNAME)', () => {
    show(pod(), '');
    click(/(Edit|Add) SPF, DMARC and DKIM/);
    expect(screen.getByLabelText('SPF on alice.podu.dev')).toHaveValue('v=spf1 include:example.com ~all');
    expect(screen.getByLabelText('DMARC on _dmarc.alice.podu.dev')).toHaveValue('v=DMARC1; p=none');
    expect(screen.getByLabelText('Selector 1')).toHaveValue('s1');
    expect(screen.getByLabelText('Record type 1')).toHaveValue('txt');
    expect(screen.getByLabelText('Key 1')).toHaveValue('v=DKIM1; k=rsa; p=MIGf');
    expect(screen.getByLabelText('Selector 2')).toHaveValue('s2');
    expect(screen.getByLabelText('Record type 2')).toHaveValue('cname');
    expect(screen.getByLabelText('CNAME target 2')).toHaveValue('s2.dkim.example.net');
  });

  it('saves SPF, DMARC, a DKIM TXT key and DKIM CNAMEs, keeping the other TXT records', async () => {
    const mxOnly = pod({ records: { '@': { A: ['8.8.8.8'], MX, TXT: ['hello'] }, _atproto: { TXT: ['did=did:plc:x'] } } });
    show(mxOnly, '');
    click(/(Edit|Add) SPF, DMARC and DKIM/);
    fireEvent.change(screen.getByLabelText('SPF on alice.podu.dev'), { target: { value: ' v=spf1 include:spf.protection.outlook.com -all ' } });
    fireEvent.change(screen.getByLabelText('DMARC on _dmarc.alice.podu.dev'), { target: { value: 'v=DMARC1; p=quarantine' } });
    click('Add DKIM key');
    expect(screen.getByLabelText('Selector 1')).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Selector 1'), { target: { value: 'mail' } });
    fireEvent.change(screen.getByLabelText('Key 1'), { target: { value: 'v=DKIM1; p=MIIB' } });
    click('Add DKIM key');
    fireEvent.change(screen.getByLabelText('Selector 2'), { target: { value: 'selector1' } });
    fireEvent.change(screen.getByLabelText('Record type 2'), { target: { value: 'cname' } });
    fireEvent.change(screen.getByLabelText('CNAME target 2'), { target: { value: 'selector1-alice._domainkey.example.onmicrosoft.com' } });
    click('Save email records');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const body = sent();
    expect(body).toEqual({
      host: 'server',
      target: '8.8.8.8',
      txt: [
        { preset: 'at-other', value: 'hello' },
        { preset: 'atproto', value: 'did=did:plc:x' },
        { preset: 'spf', value: 'v=spf1 include:spf.protection.outlook.com -all' },
        { preset: 'dmarc', value: 'v=DMARC1; p=quarantine' },
        { preset: 'dkim', selector: 'mail', value: 'v=DKIM1; p=MIIB' },
      ],
      dkimCname: [{ selector: 'selector1', target: 'selector1-alice._domainkey.example.onmicrosoft.com' }],
    });
    expect(buildEditRecords(body, MX, CTX).ok).toBe(true);
    expect(body).not.toHaveProperty('mx');
  });

  it('emptying the fields and removing the keys sends them no more', async () => {
    show(pod(), '');
    click(/(Edit|Add) SPF, DMARC and DKIM/);
    fireEvent.change(screen.getByLabelText('SPF on alice.podu.dev'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('DMARC on _dmarc.alice.podu.dev'), { target: { value: ' ' } });
    click('Remove DKIM key 2');
    click('Remove DKIM key 1');
    expect(screen.getByRole('button', { name: 'Add DKIM key' })).toHaveFocus();
    click('Save email records');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({
      host: 'server',
      target: '8.8.8.8',
      txt: [
        { preset: 'search-console', value: 'google-site-verification=abc' },
        { preset: 'atproto', value: 'did=did:plc:abc' },
      ],
    });
  });

  it.each([
    ['SPF on alice.podu.dev', 'include:example.com', SPF_MSG],
    ['DMARC on _dmarc.alice.podu.dev', 'p=none', '_dmarc has one TXT value that starts with v=DMARC1.'],
    ['Selector 1', '', PICK_SELECTOR],
    ['Key 1', 'not a key', 'A DKIM record is one TXT value with a p= key (v=DKIM1 first, if there is a v= tag), or one CNAME.'],
  ])('%s = %j is refused on the client with the same message; nothing is sent', (label, value, message) => {
    show(pod(), '');
    click(/(Edit|Add) SPF, DMARC and DKIM/);
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    click('Save email records');
    const alert = within(screen.getByRole('form', { name: 'Email authentication' })).getByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(screen.getByLabelText(label).getAttribute('aria-describedby')).toContain(alert.id);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it(`offers at most ${MAX_DKIM} DKIM keys`, () => {
    show(pod(), '');
    click(/(Edit|Add) SPF, DMARC and DKIM/);
    click('Add DKIM key');
    expect(screen.getByLabelText(`Selector ${MAX_DKIM}`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add DKIM key' })).toBeNull();
  });

  it('shows the API error inline', async () => {
    fetchMock.mockReturnValue(reply({ error: 'Too many changes. Try again later.' }, 429));
    show(pod(), '');
    click(/(Edit|Add) SPF, DMARC and DKIM/);
    click('Save email records');
    await vi.waitFor(() => expect(screen.getByText('Too many changes. Try again later.')).toBeInTheDocument());
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('Removing email (MX) with email-auth records', () => {
  it('asks first; Keep email sends nothing', () => {
    show(pod(), '');
    click('Remove MX records');
    const dialog = screen.getByRole('alertdialog', { name: 'Remove email from this pod?' });
    expect(dialog).toHaveTextContent(MX_REMOVE_WARNING);
    expect(MX_REMOVE_WARNING).toBe('Removing email also removes your email TXT records: SPF, DMARC, DKIM and names like _mta-sts.');
    expect(within(dialog).getByRole('button', { name: 'Keep email' })).toHaveFocus();
    click('Keep email');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove MX records' })).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('confirmed: sends mx [] with the other records only (no SPF, DMARC, DKIM)', async () => {
    show(pod(), '');
    click('Remove MX records');
    click('Remove email records');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({
      host: 'server',
      target: '8.8.8.8',
      txt: [
        { preset: 'search-console', value: 'google-site-verification=abc' },
        { preset: 'atproto', value: 'did=did:plc:abc' },
      ],
      mx: [],
    });
  });

  it('a custom mail-policy record (_mta-sts) counts as an email record: removing asks first; the email button still says Add', async () => {
    show(pod({ records: { '@': { A: ['8.8.8.8'], MX }, '_mta-sts': { TXT: ['v=STSv1; id=1'] }, _myservice: { TXT: ['token=1'] } } }), '');
    expect(screen.getByRole('button', { name: 'Add SPF, DMARC and DKIM' })).toBeInTheDocument();
    click('Remove MX records');
    click('Remove email records');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'custom', name: '_myservice', value: 'token=1' }], mx: [] });
  });

  it('without email-auth records there is no extra step', async () => {
    show(pod({ records: { '@': { A: ['8.8.8.8'], MX } } }), '');
    click('Remove MX records');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({ host: 'server', target: '8.8.8.8', txt: [], mx: [] });
  });
});

describe('Vercel verification on _vercel.podu.dev', () => {
  const CHECK = 'Vercel asks for a TXT record on _vercel.podu.dev';
  const VALUE = 'vc-domain-verify=alice.podu.dev,1a2b3c4d';
  const entry = { id: 7, preset: 'vercel', name: '_vercel.podu.dev', value: 'vc-domain-verify=www.alice.podu.dev,9f9f', expiresAt: '2026-12-03T10:00:00.000Z' };
  const tick = () => fireEvent.click(screen.getByRole('checkbox', { name: CHECK }));
  const fill = (v: string) => fireEvent.change(screen.getByLabelText('Value Vercel shows'), { target: { value: v } });

  it('is offered on CNAME and own-server pods, not on nameserver or taken-down pods', () => {
    for (const p of [vercelPod(), plainServer(), pod({ host: 'netlify', records: { '@': { CNAME: 'a.netlify.app' } } })]) {
      const r = show(p, '');
      expect(screen.getByRole('checkbox', { name: CHECK })).not.toBeChecked();
      expect(screen.queryByLabelText('Value Vercel shows')).toBeNull();
      r.unmount();
    }
    for (const p of [nsPod(), pod({ status: 'suspended' }), pod({ status: 'deleting' })]) {
      const r = show(p, '');
      expect(screen.queryByRole('checkbox', { name: CHECK })).toBeNull();
      r.unmount();
    }
  });

  it('shows the tick up front for Vercel and reserved pods (and while values are live); otherwise under a closed "Other hosts"', () => {
    const otherHosts = () => screen.getByRole('checkbox', { name: CHECK }).closest('details');
    for (const p of [vercelPod(), pod({ status: 'reserved' }), pod({ host: 'netlify', records: { '@': { CNAME: 'a.netlify.app' } }, sharedTxt: [entry] })]) {
      const r = show(p, '');
      expect(otherHosts()).toBeNull();
      r.unmount();
    }
    for (const p of [plainServer(), pod({ host: 'netlify', records: { '@': { CNAME: 'a.netlify.app' } } })]) {
      const r = show(p, '');
      const d = otherHosts();
      expect(d).not.toBeNull();
      expect(d).not.toHaveAttribute('open');
      expect(d!.querySelector('summary')).toHaveTextContent('Other hosts');
      r.unmount();
    }
  });

  it('ticking shows the value field with an example for this pod; the user never types _vercel', () => {
    show(vercelPod(), '');
    tick();
    const input = screen.getByLabelText('Value Vercel shows');
    expect(input.getAttribute('aria-describedby')).toMatch(/hint/);
    expect(screen.getByText(/Paste the value Vercel shows, like vc-domain-verify=alice\.podu\.dev,1a2b/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/TXT name/)).toBeNull();
  });

  it('POSTs the preset and value; 201 says it is added, in a status region, and refreshes', async () => {
    fetchMock.mockReturnValue(reply({ status: 'active', value: VALUE }, 201));
    show(vercelPod(), '');
    tick();
    fill(` ${VALUE} `);
    click('Save');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/pods/alice/shared-txt');
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ preset: 'vercel', value: VALUE });
    const status = screen.getAllByRole('status').find((el) => el.textContent === SHARED_ADDED);
    expect(status).toHaveAttribute('aria-live', 'polite');
  });

  it('202 says it is saved and on its way', async () => {
    fetchMock.mockReturnValue(reply({ status: 'pending', value: VALUE, message: SHARED_PENDING }, 202));
    show(vercelPod(), '');
    tick();
    fill(VALUE);
    click('Save');
    await vi.waitFor(() => expect(screen.getByText(SHARED_PENDING)).toBeInTheDocument());
    expect(screen.getByText(SHARED_PENDING)).toHaveAttribute('role', 'status');
  });

  it('a 4xx shows the API message as an alert linked to the field', async () => {
    fetchMock.mockReturnValue(reply({ error: 'Vercel verification is busy right now. Try again in a day.' }, 409));
    show(vercelPod(), '');
    tick();
    fill(VALUE);
    click('Save');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Vercel verification is busy right now. Try again in a day.');
    expect(screen.getByLabelText('Value Vercel shows').getAttribute('aria-describedby')).toContain(alert.id);
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ['vc-domain-verify=evilalice.podu.dev,1a2b', 'That value is for another domain. Here it must be for alice.podu.dev or a name under it.'],
    ['vc-domain-verify=bob.podu.dev,1a2b', 'That value is for another domain.'],
    ['hello', 'Copy the whole value Vercel shows; it names your pod, like vc-domain-verify=alice.podu.dev,'],
  ])('%j is refused on the client with the API message; nothing is sent', (value, message) => {
    show(vercelPod(), '');
    tick();
    fill(value);
    click('Save');
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists each value with its removal date and removes it (DELETE); 202 says it is on its way', async () => {
    fetchMock.mockReturnValue(reply({ ok: true, status: 'pending' }, 202));
    show(pod({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, sharedTxt: [entry] }), '');
    const list = screen.getByRole('list', { name: 'Verification values for alice.podu.dev' });
    expect(list).toHaveTextContent('_vercel.podu.dev');
    expect(list).toHaveTextContent('vc-domain-verify=www.alice.podu.dev,9f9f');
    expect(list).toHaveTextContent('Removed on 3 Dec 2026');
    click(`Remove ${entry.value}`);
    click('Remove value'); // a live record: confirm first
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/pods/alice/shared-txt/7');
    expect(init.method).toBe('DELETE');
    expect(screen.getByText(SHARED_REMOVE_PENDING)).toHaveAttribute('role', 'status');
  });

  it('a failed removal shows the API message', async () => {
    fetchMock.mockReturnValue(reply({ error: 'That verification value was not found.' }, 404));
    show(pod({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, sharedTxt: [entry] }), '');
    click(`Remove ${entry.value}`);
    click('Remove value');
    expect(await screen.findByRole('alert')).toHaveTextContent('That verification value was not found.');
  });

  it('at the per-pod limit the box is replaced by a note', () => {
    const second = { ...entry, id: 8, value: 'vc-domain-verify=alice.podu.dev,abab' };
    show(pod({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, sharedTxt: [entry, second] }), '');
    expect(screen.queryByRole('checkbox', { name: CHECK })).toBeNull();
    expect(screen.getByText(SHARED_FULL)).toBeInTheDocument();
  });
});
