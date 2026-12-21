import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import type { MyPod } from '@/lib/pods/queries';
import { buildEditRecords, buildRecords, type PodRecords, type TxtEntry } from '@/lib/pods/records';
import { txtRows } from '@/lib/pods/txt-presets';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }), usePathname: () => '/pods/alice' }));
const { pod: basePod, renderPod, section, targetInput } = await import('./pod-page-helpers');

const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const MX = [{ priority: 10, host: 'mx.example.com' }];
// "@" TXT + SPF + DMARC + 2 DKIM (one CNAME) + _x
const FULL: PodRecords = {
  '@': { A: ['8.8.8.8'], MX, TXT: ['google-site-verification=abc', 'v=spf1 include:example.com ~all'] },
  _atproto: { TXT: ['did=did:plc:abc'] },
  _dmarc: { TXT: ['v=DMARC1; p=none'] },
  's1._domainkey': { TXT: ['v=DKIM1; k=rsa; p=MIGf'] },
  's2._domainkey': { CNAME: 's2.dkim.example.net' },
};
const pod = (over: Partial<MyPod> = {}): MyPod => basePod({ host: 'server', records: FULL, ...over, txt: over.txt ?? txtRows(over.records ?? FULL, 'alice') });
const show = (p: MyPod) => renderPod(p, {}, '');
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(() => reply({ status: 'active' }, 200));
  vi.stubGlobal('fetch', fetchMock);
  refresh.mockReset();
});
afterEach(() => vi.unstubAllGlobals());
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const sent = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body);

describe('every PATCH path keeps every record kind', () => {
  it('Change where it points to a new IP keeps all records', async () => {
    show(pod());
    click('Change where it points');
    fireEvent.change(targetInput(), { target: { value: '1.1.1.1' } });
    click('Save change');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const b = buildEditRecords(sent(), MX);
    expect(b).toEqual({ ok: true, records: { ...FULL, '@': { ...FULL['@'], A: ['1.1.1.1'] } } });
  });
  it('removing the plain "@" TXT by its row keeps SPF and everything else', async () => {
    show(pod());
    click('Remove TXT alice: google-site-verification=abc');
    click('Remove record'); // a live record: confirm first
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const b = buildEditRecords(sent(), MX);
    expect(b).toEqual({ ok: true, records: { ...FULL, '@': { A: ['8.8.8.8'], MX, TXT: ['v=spf1 include:example.com ~all'] } } });
  });
  it('editing a verification TXT by its row keeps every other record', async () => {
    show(pod());
    click('Edit TXT _atproto.alice: did=did:plc:abc');
    fireEvent.change(screen.getByLabelText('TXT value'), { target: { value: 'did=did:plc:new' } });
    click('Save value');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(buildEditRecords(sent(), MX)).toEqual({ ok: true, records: { ...FULL, _atproto: { TXT: ['did=did:plc:new'] } } });
  });
  it('Email-auth save with no change rebuilds exactly the stored records', async () => {
    show(pod());
    click('Edit SPF, DMARC and DKIM');
    click('Save email records');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const body = sent();
    expect(body).not.toHaveProperty('mx');
    expect(buildEditRecords(body, MX)).toEqual({ ok: true, records: FULL });
  });
  it('MX remove result keeps "@" TXT and _x only', async () => {
    show(pod());
    click('Remove MX records');
    click('Remove email records');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(buildEditRecords(sent(), MX)).toEqual({
      ok: true,
      records: { '@': { A: ['8.8.8.8'], TXT: ['google-site-verification=abc'] }, _atproto: { TXT: ['did=did:plc:abc'] } },
    });
  });
  it('a CNAME pod never shows email-auth fields; a target change sends its TXT as they are', async () => {
    show(pod({ host: 'vercel', records: { '@': { CNAME: 'x.vercel-dns.com' }, _discord: { TXT: ['dh=0a'] } } }));
    expect(screen.queryByLabelText(/^SPF/)).toBeNull();
    expect(screen.queryByRole('button', { name: /SPF, DMARC and DKIM/ })).toBeNull();
    click('Change where it points');
    click('Save change');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent().txt).toEqual([{ preset: 'discord', value: 'dh=0a' }]);
  });
  it('locked/deleting pods render no shared-verification checkbox and no Verification section', () => {
    for (const status of ['suspended', 'deleting'] as const) {
      const r = show(pod({ status, host: 'vercel', records: { '@': { CNAME: 'x.vercel-dns.com' } } }));
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(section('verification')).toBeNull();
      r.unmount();
    }
  });
});

describe('claim cannot carry email-auth', () => {
  it('buildRecords refuses _dmarc, DKIM and SPF on a fresh pod', () => {
    const lists: TxtEntry[][] = [[{ preset: 'dmarc', value: 'v=DMARC1; p=none' }], [{ preset: 'spf', value: 'v=spf1 -all' }], [{ preset: 'dkim', selector: 's1', value: 'v=DKIM1; p=x' }]];
    for (const txt of lists) {
      expect(buildRecords({ host: 'server', target: '8.8.8.8', txt }).ok).toBe(false);
    }
    expect(buildRecords({ host: 'server', target: '8.8.8.8', dkimCname: [{ selector: 's1', target: 'a.example.com' }] }).ok).toBe(false);
  });
});
