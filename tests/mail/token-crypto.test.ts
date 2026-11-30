import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadMailKey, openSealed, seal, type MailKey } from '@/lib/mail/token-crypto';

const raw = () => randomBytes(32).toString('base64');
const keyOf = (r: string): MailKey => {
  const k = loadMailKey(r);
  if (!k.ok) throw new Error('bad test key');
  return k.key;
};

describe('loadMailKey', () => {
  it('accepts 32 random bytes in base64 (openssl rand -base64 32), with surrounding whitespace', () => {
    const k = loadMailKey(`  ${raw()}\n`);
    expect(k.ok).toBe(true);
    if (k.ok) expect(k.key.kid).toMatch(/^[0-9a-f]{8}$/);
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])('missing when %s', (_l, v) => {
    expect(loadMailKey(v)).toEqual({ ok: false, reason: 'missing' });
  });

  it.each([
    ['16 bytes', randomBytes(16).toString('base64')],
    ['48 bytes', randomBytes(48).toString('base64')],
    ['hex', randomBytes(32).toString('hex')],
    ['not base64', '!'.repeat(44)],
  ])('invalid when %s', (_l, v) => {
    expect(loadMailKey(v)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('the key id is stable for a key and differs between keys', () => {
    const r = raw();
    expect(keyOf(r).kid).toBe(keyOf(r).kid);
    expect(keyOf(r).kid).not.toBe(keyOf(raw()).kid);
  });
});

describe('seal / openSealed', () => {
  const k = keyOf(raw());

  it('round-trips, in the v1.<kid>.<iv>.<ciphertext+tag> format, with a fresh IV each time', () => {
    const a = seal(k, 'mail:refresh', 'refresh-token-value');
    const b = seal(k, 'mail:refresh', 'refresh-token-value');
    expect(a).toMatch(new RegExp(`^v1\\.${k.kid}\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]+$`));
    expect(a).not.toBe(b);
    expect(a).not.toContain('refresh-token-value');
    expect(openSealed(k, 'mail:refresh', a)).toEqual({ ok: true, value: 'refresh-token-value' });
    expect(openSealed(k, 'mail:refresh', b)).toEqual({ ok: true, value: 'refresh-token-value' });
  });

  it('a different key fails as key_changed', () => {
    const sealed = seal(k, 'mail:access', 'x');
    expect(openSealed(keyOf(raw()), 'mail:access', sealed)).toEqual({ ok: false, reason: 'key_changed' });
  });

  it('a tampered ciphertext, IV or tag fails as tampered', () => {
    const sealed = seal(k, 'mail:access', 'some access token');
    const [v, kid, iv, ct] = sealed.split('.');
    const flip = (s: string) => {
      const b = Buffer.from(s, 'base64url');
      b[0] ^= 1;
      return b.toString('base64url');
    };
    const flipLast = (s: string) => {
      const b = Buffer.from(s, 'base64url');
      b[b.length - 1] ^= 1;
      return b.toString('base64url');
    };
    expect(openSealed(k, 'mail:access', [v, kid, iv, flip(ct)].join('.'))).toEqual({ ok: false, reason: 'tampered' });
    expect(openSealed(k, 'mail:access', [v, kid, flip(iv), ct].join('.'))).toEqual({ ok: false, reason: 'tampered' });
    expect(openSealed(k, 'mail:access', [v, kid, iv, flipLast(ct)].join('.'))).toEqual({ ok: false, reason: 'tampered' });
  });

  it('a value sealed for one purpose does not open as another (swapped fields)', () => {
    const sealed = seal(k, 'mail:refresh', 'r');
    expect(openSealed(k, 'mail:access', sealed)).toEqual({ ok: false, reason: 'tampered' });
    expect(openSealed(k, 'mail:oauth-cookie', sealed)).toEqual({ ok: false, reason: 'tampered' });
  });

  it.each([
    ['empty', ''],
    ['plain text', 'just-a-token'],
    ['wrong version', seal(k, 'mail:access', 'x').replace(/^v1/, 'v2')],
    ['short IV', `v1.${k.kid}.AAAA.${Buffer.alloc(20).toString('base64url')}`],
    ['no tag', `v1.${k.kid}.${Buffer.alloc(12).toString('base64url')}.AAAA`],
    ['extra part', `${seal(k, 'mail:access', 'x')}.x`],
  ])('a malformed value (%s) fails as format', (_l, v) => {
    expect(openSealed(k, 'mail:access', v)).toEqual({ ok: false, reason: 'format' });
  });
});
