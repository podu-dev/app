import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signBody } from '@/lib/desk/sign';

describe('signBody (contract: lower-hex HMAC-SHA256 of `timestamp + "." + rawBody`)', () => {
  const secret = 'k'.repeat(40);
  const body = '{"reportId":"1234","podName":"myapp","details":"Ünïcödé text"}';

  it('matches an independently computed vector', () => {
    const expected = createHmac('sha256', Buffer.from(secret, 'utf8')).update(Buffer.from(`1795400000.${body}`, 'utf8')).digest('hex');
    expect(signBody(secret, 1795400000, body)).toBe(expected);
    expect(signBody(secret, 1795400000, body)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('matches a fixed published vector', () => {
    // HMAC-SHA256(key "secret", "1.{}") computed once with openssl; pins the exact message layout.
    expect(signBody('secret', 1, '{}')).toBe('1122767b193110cfec322b6f199b599edbf608ed087f2d27afb0b97d99523908');
    expect(signBody('secret', 1, '{}')).not.toBe(signBody('secret', 1, '{ }'));
    expect(signBody('secret', 2, '{}')).not.toBe(signBody('secret', 1, '{}'));
  });
});
