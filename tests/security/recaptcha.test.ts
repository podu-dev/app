import { describe, it, expect, vi, afterEach } from 'vitest';
import { verifyRecaptcha, verifyRecaptchaV2 } from '@/lib/security/recaptcha';

const HOST = 'www.podu.dev';
const reply = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body)));

afterEach(() => vi.unstubAllEnvs());

describe('verifyRecaptcha', () => {
  it('accepts success + claim action + score >= 0.5, posting secret/response/remoteip as a form', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 's3cret');
    const f = reply({ success: true, action: 'claim', score: 0.9, hostname: HOST });
    expect(await verifyRecaptcha('tok', '203.0.113.5', HOST, 'claim', f as unknown as typeof fetch)).toEqual({ ok: true, score: 0.9 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://www.google.com/recaptcha/api/siteverify');
    expect(init.method).toBe('POST');
    const form = new URLSearchParams(String(init.body));
    expect(form.get('secret')).toBe('s3cret');
    expect(form.get('response')).toBe('tok');
    expect(form.get('remoteip')).toBe('203.0.113.5');
    expect(init.signal).toBeTruthy();
  });
  it('requires the action to match what the caller expects', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 's');
    const f = (action: string) => reply({ success: true, action, score: 0.9, hostname: HOST }) as unknown as typeof fetch;
    expect((await verifyRecaptcha('t', null, HOST, 'report', f('report'))).ok).toBe(true);
    expect((await verifyRecaptcha('t', null, HOST, 'report', f('claim'))).ok).toBe(false);
    expect((await verifyRecaptcha('t', null, HOST, 'claim', f('report'))).ok).toBe(false);
  });
  it('omits remoteip when unknown', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 's');
    const f = reply({ success: true, action: 'claim', score: 0.5, hostname: HOST });
    expect((await verifyRecaptcha('t', null, HOST, 'claim', f as unknown as typeof fetch)).ok).toBe(true);
    expect(new URLSearchParams(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body)).has('remoteip')).toBe(false);
  });
  it('rejects a low score and flags it as score-only, so the caller can offer the v2 checkbox', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 's');
    expect(await verifyRecaptcha('t', null, HOST, 'claim', reply({ success: true, action: 'claim', score: 0.49, hostname: HOST }) as unknown as typeof fetch)).toEqual({ ok: false, score: 0.49, lowScore: true });
  });
  it('does not flag lowScore when anything besides the score is wrong too', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 's');
    for (const body of [
      { success: false, action: 'claim', score: 0.1, hostname: HOST },
      { success: true, action: 'report', score: 0.1, hostname: HOST },
      { success: true, action: 'claim', score: 0.1, hostname: 'evil.example' },
      { success: true, action: 'claim', hostname: HOST },
    ]) {
      const r = await verifyRecaptcha('t', null, HOST, 'claim', reply(body) as unknown as typeof fetch);
      expect(r.ok, JSON.stringify(body)).toBe(false);
      expect(r.lowScore, JSON.stringify(body)).toBeUndefined();
    }
  });
  it('rejects a token solved on another hostname, or with no hostname', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 's');
    for (const hostname of ['evil.example', 'podu.dev', 'www.podu.dev.evil.example', undefined]) {
      const f = reply({ success: true, action: 'claim', score: 0.9, hostname });
      expect((await verifyRecaptcha('t', null, HOST, 'claim', f as unknown as typeof fetch)).ok, String(hostname)).toBe(false);
    }
    const ok = reply({ success: true, action: 'claim', score: 0.9, hostname: 'WWW.PODU.DEV' });
    expect((await verifyRecaptcha('t', null, HOST, 'claim', ok as unknown as typeof fetch)).ok).toBe(true);
  });
  it('rejects a wrong action', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 's');
    expect((await verifyRecaptcha('t', null, HOST, 'claim', reply({ success: true, action: 'login', score: 0.9, hostname: HOST }) as unknown as typeof fetch)).ok).toBe(false);
  });
  it('rejects success:false', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 's');
    expect(await verifyRecaptcha('t', null, HOST, 'claim', reply({ success: false }) as unknown as typeof fetch)).toEqual({ ok: false, score: 0 });
  });
  it('fails closed on a network error, without logging secret or token', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 'topsecret');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = vi.fn(async () => {
      throw new Error('boom topsecret');
    });
    expect(await verifyRecaptcha('mytoken', null, HOST, 'claim', f as unknown as typeof fetch)).toEqual({ ok: false, score: 0 });
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/topsecret|mytoken/);
    spy.mockRestore();
  });
  it('fails closed on a non-JSON or non-200 reply', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', 's');
    const f = vi.fn(async () => new Response('<html>', { status: 502 }));
    expect((await verifyRecaptcha('t', null, HOST, 'claim', f as unknown as typeof fetch)).ok).toBe(false);
  });
  it('fails closed without a secret and without calling Google', async () => {
    vi.stubEnv('RECAPTCHA_SECRET', '');
    const f = reply({ success: true, action: 'claim', score: 1, hostname: HOST });
    expect((await verifyRecaptcha('t', null, HOST, 'claim', f as unknown as typeof fetch)).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});

describe('verifyRecaptchaV2', () => {
  it('accepts success on our host, posting the v2 secret, token and ip', async () => {
    vi.stubEnv('RECAPTCHA_V2_SECRET', 'v2secret');
    vi.stubEnv('RECAPTCHA_SECRET', 'v3secret');
    const f = reply({ success: true, hostname: HOST });
    expect(await verifyRecaptchaV2('tok2', '203.0.113.5', HOST, f as unknown as typeof fetch)).toEqual({ ok: true });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://www.google.com/recaptcha/api/siteverify');
    const form = new URLSearchParams(String(init.body));
    expect(form.get('secret')).toBe('v2secret');
    expect(form.get('response')).toBe('tok2');
    expect(form.get('remoteip')).toBe('203.0.113.5');
    expect(init.signal).toBeTruthy();
  });
  it('rejects success:false and a token solved on another host', async () => {
    vi.stubEnv('RECAPTCHA_V2_SECRET', 's');
    for (const body of [{ success: false, hostname: HOST }, { success: true, hostname: 'evil.example' }, { success: true }]) {
      expect((await verifyRecaptchaV2('t', null, HOST, reply(body) as unknown as typeof fetch)).ok, JSON.stringify(body)).toBe(false);
    }
  });
  it('fails closed without the v2 secret and without calling Google', async () => {
    vi.stubEnv('RECAPTCHA_V2_SECRET', '');
    vi.stubEnv('RECAPTCHA_SECRET', 'v3secret');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = reply({ success: true, hostname: HOST });
    expect((await verifyRecaptchaV2('t', null, HOST, f as unknown as typeof fetch)).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
    spy.mockRestore();
  });
  it('fails closed on a network error without logging the secret or token', async () => {
    vi.stubEnv('RECAPTCHA_V2_SECRET', 'topsecret');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = vi.fn(async () => {
      throw new Error('boom topsecret mytoken');
    });
    expect((await verifyRecaptchaV2('mytoken', null, HOST, f as unknown as typeof fetch)).ok).toBe(false);
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/topsecret|mytoken/);
    spy.mockRestore();
  });
});
