import { describe, expect, it } from 'vitest';
import { txtRows } from '@/lib/pods/txt-presets';
import type { PodRecords } from '@/lib/pods/records';
import { DUPLICATE_VALUE, NS_NO_TXT, pointingOf, sameEntry, txtBody } from '@/app/(dash)/pods/[name]/_components/pod-patch';

const pod = (host: string | null, records: PodRecords, status = host ? 'active' : 'reserved') => ({ name: 'alice', host, status, records, txt: txtRows(records, 'alice') });

describe('txtBody: one TXT list change as the PATCH body, checked with the API rules', () => {
  it('a reserved pod sends the TXT list alone (it stays reserved); `_x` presets only', () => {
    const p = pod(null, {});
    expect(pointingOf(p)).toBeNull();
    expect(txtBody(p, 'alice', [{ preset: 'discord', value: 'dh=0abc' }])).toEqual({ ok: true, body: { txt: [{ preset: 'discord', value: 'dh=0abc' }] } });
    const atName = txtBody(p, 'alice', [{ preset: 'search-console', value: 'google-site-verification=abc' }]);
    expect(atName.ok).toBe(false);
  });

  it('a pointed pod sends host, target, the full TXT list and its DKIM CNAMEs', () => {
    const p = pod('vercel', { '@': { CNAME: 'alice.vercel.app' }, _discord: { TXT: ['dh=0abc'] } });
    expect(pointingOf(p)).toEqual({ host: 'vercel', target: 'alice.vercel.app' });
    const r = txtBody(p, 'alice', [{ preset: 'discord', value: 'dh=0abc' }, { preset: 'atproto', value: 'did=did:plc:abc' }]);
    expect(r).toEqual({ ok: true, body: { host: 'vercel', target: 'alice.vercel.app', txt: [{ preset: 'discord', value: 'dh=0abc' }, { preset: 'atproto', value: 'did=did:plc:abc' }] } });
  });

  it('refuses an identical value twice on a multi-value preset, before the API sees it', () => {
    const p = pod('server', { '@': { A: ['203.0.113.10'], TXT: ['google-site-verification=abc'] } });
    const twice = [
      { preset: 'search-console' as const, value: 'google-site-verification=abc' },
      { preset: 'search-console' as const, value: 'google-site-verification=abc' },
    ];
    expect(txtBody(p, 'alice', twice)).toEqual({ ok: false, error: DUPLICATE_VALUE });
  });

  it('custom entries compare by name too: the same value at two names is fine, at one name twice is refused', () => {
    const p = pod('vercel', { '@': { CNAME: 'alice.vercel.app' } });
    const two = [
      { preset: 'custom' as const, name: '_a', value: 'x' },
      { preset: 'custom' as const, name: '_b', value: 'x' },
    ];
    expect(txtBody(p, 'alice', two)).toEqual({ ok: true, body: { host: 'vercel', target: 'alice.vercel.app', txt: two } });
    expect(sameEntry(two[0], two[1])).toBe(false);
    expect(txtBody(p, 'alice', [two[0], { ...two[0] }])).toEqual({ ok: false, error: DUPLICATE_VALUE });
  });

  it('a CNAME pod gets the API message for TXT on the pod name', () => {
    const p = pod('vercel', { '@': { CNAME: 'alice.vercel.app' } });
    const r = txtBody(p, 'alice', [{ preset: 'search-console', value: 'google-site-verification=abc' }]);
    expect(r.ok).toBe(false);
  });

  it('a pod on its own nameservers holds no other records', () => {
    const p = pod('ns', { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } });
    expect(txtBody(p, 'alice', [{ preset: 'discord', value: 'dh=0abc' }])).toEqual({ ok: false, error: NS_NO_TXT });
  });
});
