import { describe, it, expect } from 'vitest';
import { TXT_VALUE_MAX, validateHostname, validatePublicIp, validateTxtValue, validateNameservers } from '@/lib/pods/validate';

const ok = { ok: true };
describe('validateHostname', () => {
  it.each(['cname.vercel-dns.com', 'alice.github.io', 'a-b.example.co.uk'])('accepts %s', (h) => expect(validateHostname(h)).toEqual(ok));
  it('accepts notpodu.dev', () => expect(validateHostname('notpodu.dev')).toEqual(ok));
  it.each(['podu.dev', 'x.podu.dev', 'X.PODU.DEV.'])('rejects podu.dev host %s', (h) =>
    expect(validateHostname(h)).toEqual({ ok: false, error: "A pod can't point at another podu.dev address." }));
  it.each(['localhost', '203.0.113.10', 'no_underscore.com', 'trailing-.com', '', 'a..com', 'x._domainkey.example.com'])('rejects %s', (h) =>
    expect(validateHostname(h).ok).toBe(false));
  it('underscoreLabels accepts a leading underscore on inner labels only', () => {
    expect(validateHostname('x._domainkey.example.com', { underscoreLabels: true })).toEqual(ok);
    expect(validateHostname('example._com', { underscoreLabels: true }).ok).toBe(false);
    expect(validateHostname('x.__y.example.com', { underscoreLabels: true }).ok).toBe(false);
    expect(validateHostname('x._domainkey.podu.dev', { underscoreLabels: true })).toEqual({ ok: false, error: "A pod can't point at another podu.dev address." });
  });
});

describe('validatePublicIp', () => {
  it('accepts public v4', () => expect(validatePublicIp('8.8.8.8')).toEqual(ok));
  it.each(['10.0.0.1', '127.0.0.1', '192.168.1.1', '172.16.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '203.0.113.10'])(
    'rejects non-public v4 %s', (ip) => expect(validatePublicIp(ip).ok).toBe(false));
  it.each(['2606:4700:4700::1111', '::1', '2001:db8::1', '2606:4700:4700::1111%eth0', '::ffff:8.8.8.8'])('rejects IPv6 %s with the IPv4-only message', (ip) =>
    expect(validatePublicIp(ip)).toEqual({ ok: false, error: 'Podu supports IPv4 only. Use an A record (IPv4) or a CNAME.' }));
  it.each(['010.8.8.8', '8.8.8', '0x8.8.8.8', '134744072'])('rejects non-canonical v4 %s', (ip) =>
    expect(validatePublicIp(ip)).toEqual({ ok: false, error: 'Enter the IP address in its usual form, like 8.8.8.8.' }));
  it('rejects garbage', () => expect(validatePublicIp('not-an-ip')).toEqual({ ok: false, error: 'Enter a valid IP address.' }));
});

describe('validateTxtValue', () => {
  it('accepts normal value', () => expect(validateTxtValue('vc-domain-verify=alice.podu.dev,abc')).toEqual(ok));
  it(`rejects empty and longer than TXT_VALUE_MAX (${TXT_VALUE_MAX})`, () => {
    expect(validateTxtValue('').ok).toBe(false);
    expect(validateTxtValue('x'.repeat(TXT_VALUE_MAX))).toEqual(ok);
    expect(validateTxtValue('x'.repeat(TXT_VALUE_MAX + 1)).ok).toBe(false);
  });
  it('accepts every printable ASCII character, space and tilde included', () => {
    expect(validateTxtValue(' !"#$%&\'()*+,-./09:;<=>?@AZ[\\]^_`az{|}~')).toEqual(ok);
  });
  it.each(['caf\u00e9', 'a\nb', 'tab\there', 'nul\u0000', 'del\u007f', 'emoji\u{1f600}', '\u200bzero-width'])('rejects non-printable or non-ASCII %j', (v) =>
    expect(validateTxtValue(v)).toEqual({ ok: false, error: 'A TXT value can use only printable ASCII characters (letters, digits, spaces and symbols like = . - _ :).' }));
});

describe('validateNameservers', () => {
  it('accepts 2–6 distinct hosts', () => expect(validateNameservers(['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com'])).toEqual(ok));
  it('rejects 1 or 7', () => {
    const err = { ok: false, error: 'Enter 2 to 6 nameservers.' };
    expect(validateNameservers(['ns1.example.com'])).toEqual(err);
    expect(validateNameservers(Array.from({ length: 7 }, (_, i) => `ns${i}.example.com`))).toEqual(err);
  });
  it('rejects duplicates and podu.dev hosts', () => {
    expect(validateNameservers(['ns1.example.com', 'ns1.example.com'])).toEqual({ ok: false, error: 'Each nameserver must be different.' });
    expect(validateNameservers(['ns1.podu.dev', 'ns2.example.com'])).toEqual({ ok: false, error: "Nameservers can't be under podu.dev." });
  });
});
