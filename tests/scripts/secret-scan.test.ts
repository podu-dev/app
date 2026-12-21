import { describe, expect, it } from 'vitest';

import { scanSecrets } from '../../scripts/lib/secret-scan.mjs';

/** Secret-looking samples, assembled at run time so this file holds none of them whole. */
const k = (...parts: string[]) => parts.join('');
/** 40 characters that pass the randomness test (upper, lower, digits, high entropy). */
const RANDOM = k('Zx9Qw3Er7T', 'y1Ui5Op8As', '2Df4Gh6Jk0', 'Lm7Nb4Vc1X');
const kinds = (path: string, line: string) => scanSecrets(path, line).map((f) => f.kind);

describe('secret scan: forms a real secret takes', () => {
  it.each([
    ['YAML, unquoted', `api_key: ${RANDOM}`],
    ['shell export, lower case', `export auth_secret=${RANDOM}`],
    ['URL query ?token=', `https://api.example.io/v1?token=${RANDOM}`],
    ['libsql URL with authToken', `libsql://db-name.turso.io?authToken=${RANDOM}`],
    ['Authorization header', `Authorization: Bearer ${RANDOM}`],
    ['Bearer in code', `headers: { authorization: 'Bearer ${RANDOM}' }`],
  ])('%s', (_, line) => {
    expect(kinds('src/x.ts', line)).toContain('high-entropy secret');
  });

  it('a Microsoft Graph (Entra) client secret, quoted or not', () => {
    const secret = k('Xy1', '8Q~', 'abcdefghijklmnopqrstuvwxyzABCDEFGH');
    expect(kinds('src/x.ts', `GRAPH_CLIENT_SECRET=${secret}`)).toContain('Azure client secret');
    expect(kinds('src/x.ts', `{ "clientSecret": "${secret}" }`)).toContain('Azure client secret');
  });

  it('a Supabase secret key', () => {
    expect(kinds('src/x.ts', `const key = '${k('sb_', 'secret_', RANDOM)}';`)).toContain('Supabase secret key');
  });

  it('a private key body without its header line', () => {
    expect(kinds('src/x.ts', `const der = '${k('MII', 'EvQIBADANBgkqhkiG9w0BAQEFAASC', RANDOM)}';`)).toContain('base64 key or certificate');
  });

  it('an IPv4 address in a URL', () => {
    expect(kinds('src/x.ts', `fetch('http://${[93, 184, 216, 34].join('.')}/x')`)).toEqual(['public IPv4']);
    expect(kinds('src/x.ts', `fetch('http://${[10, 0, 0, 5].join('.')}/admin')`)).toEqual(['reserved IPv4 outside tests']);
  });

  it("Google Public DNS's 8.8.4.0/24 block passes in tests only; its neighbours never do", () => {
    const a = (...p: number[]) => p.join('.');
    expect(kinds('tests/pods/x.test.ts', `const ip = '${a(8, 8, 4, 62)}';`)).toEqual([]);
    expect(kinds('src/x.ts', `const ip = '${a(8, 8, 4, 62)}';`)).toEqual(['public IPv4']);
    expect(kinds('tests/pods/x.test.ts', `const ip = '${a(8, 8, 5, 1)}';`)).toEqual(['public IPv4']);
    expect(kinds('tests/pods/x.test.ts', `const ip = '${a(8, 8, 3, 255)}';`)).toEqual(['public IPv4']);
  });

  it('a global IPv6 address, compressed or full', () => {
    expect(kinds('src/x.ts', `// server ${k('2603:1030', ':20e:3::23c')}`)).toEqual(['public IPv6']);
    expect(kinds('src/x.ts', `const h = '${k('2a01:4f8:c0c:', '1234:0:0:0:1')}';`)).toEqual(['public IPv6']);
  });

  it('a unique-local IPv6 address only in tests and the network helpers', () => {
    const line = `const a = '${k('fd00', '::1')}';`;
    expect(kinds('src/x.ts', line)).toEqual(['reserved IPv6 outside tests']);
    expect(kinds('tests/x.test.ts', line)).toEqual([]);
    expect(kinds('src/lib/net/x.ts', line)).toEqual([]);
  });
});

describe('secret scan: what stays allowed', () => {
  it.each([
    ['documentation, loopback, resolvers and ranges', "['2001:db8::1', '::1', '::', '2001:4860:4860::8888', '2606:4700::1111', '2603:1030::/32']"],
    ['a full-form public resolver address', "'2001:4860:4860:0:0:0:0:8888'"],
    ['CSS pseudo-elements, times and MAC addresses', "'a::before', '12:30:45', '00:1a:2b:3c:4d:5e'"],
    ['a mapped IPv4 address in a comment', '// unwraps ::ffff:a.b.c.d'],
    ['a path segment that looks like an address', "'node_modules/pkg/1.2.3.4'"],
    ['Bearer with a placeholder or a test value', "'Bearer ${secret}', 'Bearer cron-secret-value-1234567890'"],
    ['an env name read in code', 'const apiKey = process.env.RECAPTCHA_SECRET_KEY;'],
    ['a query parameter with a placeholder', 'https://api.example.io/v1?token=${token}'],
  ])('%s', (_, line) => {
    expect(kinds('src/x.ts', line)).toEqual([]);
  });
});
