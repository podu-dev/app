import { describe, it, expect } from 'vitest';
import { assertNotProtected, isProtectedName, PLATFORM_RECORDS } from '@/lib/dns/protected';
import { DnsError } from '@/lib/dns/types';

const refused = (name: string, zone?: string) => {
  let err: unknown;
  try {
    assertNotProtected(name, zone);
  } catch (e) {
    err = e;
  }
  expect(err, name).toBeInstanceOf(DnsError);
  expect((err as DnsError).message).toBe('Protected name');
  expect((err as DnsError).retryable).toBe(false);
};

describe('assertNotProtected', () => {
  it('refuses the apex: empty, @, and the zone name itself', () => {
    for (const n of ['', ' ', '@', 'podu.dev', 'PODU.DEV.', 'podu.dev.']) refused(n);
    refused('example.org', 'example.org');
  });

  it('refuses platform labels at the pod position', () => {
    for (const n of [
      'www', '_dmarc', '_domainkey', 'autodiscover', '_dnsauth', '_acme-challenge', '_mta-sts', 'mta-sts',
      '_smtp._tls', '_tls', 'selector1', 'selector2', 'enterpriseregistration', 'enterpriseenrollment', 'lyncdiscover',
      'sip', 'msoid', '_github-challenge-podu-dev', '_gh-podu-dev-o', 'google-site-verification', '*', '_psl', '_vercel',
    ]) refused(n);
  });

  it('refuses the shared and Public Suffix List names at the zone level: _psl, _vercel', () => {
    refused('_psl');
    refused('_vercel');
    refused('_VERCEL.');
  });

  it('a pod named like a platform label can never be written, under any sub-name', () => {
    for (const pod of ['www', '_dmarc', '_domainkey', '_psl', '_vercel', 'selector1', 'mail']) {
      refused(pod);
      refused(`_x.${pod}`);
      refused(`s1._domainkey.${pod}`);
      refused(`_dmarc.${pod}`);
    }
  });

  it('refuses every TECHNICAL_NAMES entry (mail, ns1, localhost, wpad...)', () => {
    for (const n of ['mail', 'ns1', 'localhost', 'wpad', 'smtp', 'www2']) refused(n);
  });

  it('refuses _domainkey except in a pod DKIM name <selector>._domainkey.<pod>', () => {
    // podu.dev's own DKIM keys: _domainkey as the last label.
    refused('selector1._domainkey');
    refused('x._domainkey');
    refused('_domainkey');
    // Not the DKIM shape under a pod.
    refused('_domainkey.alice');
    refused('a.x._domainkey.alice');
    refused('_x._domainkey.alice');
    refused('x._domainkey._domainkey.alice');
    refused('-x._domainkey.alice');
    refused(`${'a'.repeat(64)}._domainkey.alice`);
    refused('x._domainkey.alice.bob');
  });

  it('allows a pod DKIM name and a pod _dmarc name', () => {
    for (const n of ['x._domainkey.alice', 'selector1._domainkey.alice', 'S1._DomainKey.Alice.', '_dmarc.alice', 'tok-1._domainkey.alice']) {
      expect(() => assertNotProtected(n), n).not.toThrow();
      expect(isProtectedName(n), n).toBe(false);
    }
  });

  it('refuses a wildcard label anywhere (*, *.alice, x.*)', () => {
    refused('*');
    refused('*.alice');
    refused('x.*.alice');
    refused('x.*');
    refused('*._domainkey.alice');
  });

  it('refuses names in the platform record list (PLATFORM_RECORDS by default)', () => {
    expect(Array.isArray(PLATFORM_RECORDS)).toBe(true);
    expect(() => assertNotProtected('status.alice', 'podu.dev', ['Status.Alice.'])).toThrow('Protected name');
    expect(() => assertNotProtected('status.alice', 'podu.dev', [])).not.toThrow();
  });

  it('is case-insensitive and ignores a trailing dot', () => {
    refused('WWW');
    refused('www.');
    refused('Selector1._DomainKey');
    refused('_PSL.');
    refused('_DMARC');
  });

  it('refuses malformed names with empty labels', () => {
    refused('a..alice');
    refused('.alice');
  });

  it('allows pod names and labels under a pod, including _acme-challenge.alice', () => {
    for (const n of ['alice', 'Alice', '_vercel.alice', '_acme-challenge.alice', '_dmarc.alice', 'www.alice', 'mail-app']) {
      expect(() => assertNotProtected(n), n).not.toThrow();
      expect(isProtectedName(n), n).toBe(false);
    }
  });
});

describe("podu.dev's own BIMI record", () => {
  it('default._bimi at the zone is protected; a pod keeps its own <selector>._bimi.<pod>', () => {
    expect(isProtectedName('default._bimi')).toBe(true);
    expect(isProtectedName('_bimi')).toBe(true);
    expect(isProtectedName('default._bimi.alice')).toBe(false);
  });
});
