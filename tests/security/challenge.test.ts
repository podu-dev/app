import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { issueChallenge, verifyChallenge } from '@/lib/security/challenge';

const NOW = Date.parse('2026-11-18T10:00:00.000Z');
const env = { ...process.env };
beforeEach(() => {
  process.env.AUTH_SECRET = 'test-auth-secret';
});
afterEach(() => {
  process.env = { ...env };
});

const decode = (token: string) => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));

describe('issueChallenge', () => {
  it('is base64url(payload).base64url(HMAC-SHA256(AUTH_SECRET, purpose label + payloadPart)) with u, a, exp (+5 min) and a nonce', () => {
    const t = issueChallenge(42, 'claim', NOW);
    const [p, sig] = t.split('.');
    expect(t.split('.')).toHaveLength(2);
    expect(sig).toBe(createHmac('sha256', 'test-auth-secret').update('podu:challenge:v1\n' + p).digest('base64url'));
    const payload = decode(t);
    expect(payload).toMatchObject({ u: 42, a: 'claim', exp: NOW + 5 * 60_000 });
    expect(Buffer.from(payload.n, 'base64url')).toHaveLength(16);
  });
  it('gives a different token each time (random nonce)', () => {
    expect(issueChallenge(42, 'claim', NOW)).not.toBe(issueChallenge(42, 'claim', NOW));
  });
  it('throws without AUTH_SECRET', () => {
    delete process.env.AUTH_SECRET;
    expect(() => issueChallenge(42, 'claim', NOW)).toThrow(/AUTH_SECRET/);
  });
});

describe('verifyChallenge', () => {
  it('accepts a valid token for the same user and action until it expires', () => {
    const t = issueChallenge(42, 'claim', NOW);
    expect(verifyChallenge(t, 42, 'claim', NOW)).toBe(true);
    expect(verifyChallenge(t, 42, 'claim', NOW + 5 * 60_000)).toBe(true);
  });
  it('rejects an expired token (5 min + 1 s)', () => {
    const t = issueChallenge(42, 'claim', NOW);
    expect(verifyChallenge(t, 42, 'claim', NOW + 5 * 60_000 + 1000)).toBe(false);
  });
  it("rejects another user's token", () => {
    expect(verifyChallenge(issueChallenge(43, 'claim', NOW), 42, 'claim', NOW)).toBe(false);
  });
  it('rejects another action', () => {
    expect(verifyChallenge(issueChallenge(42, 'name_request', NOW), 42, 'claim', NOW)).toBe(false);
  });
  it('rejects a token signed without the purpose label (no cross-use of the AUTH_SECRET HMAC)', () => {
    const [p] = issueChallenge(42, 'claim', NOW).split('.');
    const unlabelled = `${p}.${createHmac('sha256', 'test-auth-secret').update(p).digest('base64url')}`;
    expect(verifyChallenge(unlabelled, 42, 'claim', NOW)).toBe(false);
  });

  it('rejects a tampered signature', () => {
    const t = issueChallenge(42, 'claim', NOW);
    const [p, sig] = t.split('.');
    const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
    expect(verifyChallenge(`${p}.${flipped}`, 42, 'claim', NOW)).toBe(false);
  });
  it('rejects a tampered payload (re-signed with another secret or not at all)', () => {
    const t = issueChallenge(43, 'claim', NOW);
    const [, sig] = t.split('.');
    const tampered = Buffer.from(JSON.stringify({ ...decode(t), u: 42 })).toString('base64url');
    expect(verifyChallenge(`${tampered}.${sig}`, 42, 'claim', NOW)).toBe(false);
    const otherSig = createHmac('sha256', 'wrong').update(tampered).digest('base64url');
    expect(verifyChallenge(`${tampered}.${otherSig}`, 42, 'claim', NOW)).toBe(false);
  });
  it('rejects a token signed with another AUTH_SECRET', () => {
    const t = issueChallenge(42, 'claim', NOW);
    process.env.AUTH_SECRET = 'rotated';
    expect(verifyChallenge(t, 42, 'claim', NOW)).toBe(false);
  });
  it('returns false without AUTH_SECRET', () => {
    const t = issueChallenge(42, 'claim', NOW);
    delete process.env.AUTH_SECRET;
    expect(verifyChallenge(t, 42, 'claim', NOW)).toBe(false);
  });
  it('rejects malformed input without throwing', () => {
    const sign = (p: string) => `${p}.${createHmac('sha256', 'test-auth-secret').update('podu:challenge:v1\n' + p).digest('base64url')}`;
    const b64 = (s: string) => Buffer.from(s).toString('base64url');
    const bad: unknown[] = [
      '',
      '.',
      'abc',
      'a.b.c',
      '%%%.***',
      sign(b64('not json')),
      sign(b64('null')),
      sign(b64('[]')),
      sign(b64(JSON.stringify({ u: '42', a: 'claim', exp: NOW + 1000 }))),
      sign(b64(JSON.stringify({ u: 42, a: 'claim', exp: 'later' }))),
      sign(b64(JSON.stringify({ u: 42, a: 'claim' }))),
      undefined,
      null,
      42,
    ];
    for (const t of bad) expect(verifyChallenge(t as string, 42, 'claim', NOW)).toBe(false);
  });
});
