import ipaddr from 'ipaddr.js';

export type Result = { ok: true } | { ok: false; error: string };
const OK: Result = { ok: true };
const fail = (error: string): Result => ({ ok: false, error });

/** Lower case, trimmed, no trailing dot: the one stored form of a host name. */
export const canonicalHost = (v: string) => v.trim().toLowerCase().replace(/\.$/, '');

const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** A label that may also start with one underscore (a DNS name, not a host name: `x._domainkey.example.com`); 63 characters at most, underscore included. */
const UNDERSCORE_LABEL_RE = /^(?=.{1,63}$)_?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A host name outside podu.dev. `underscoreLabels` also accepts labels that start with "_" (never the last one), for
 * DKIM keys published as a CNAME: Microsoft 365 targets look like `selector1-<domain>._domainkey.<tenant>.<x>-v1.dkim.mail.microsoft`
 * (https://learn.microsoft.com/en-us/defender-office-365/email-authentication-dkim-configure).
 */
export function validateHostname(input: string, opts: { underscoreLabels?: boolean } = {}): Result {
  const h = input.trim().toLowerCase().replace(/\.$/, '');
  if (!h || h.length > 253) return fail('Enter a host name like cname.vercel-dns.com.');
  if (ipaddr.isValid(h)) return fail('Enter a host name, not an IP address.');
  const labels = h.split('.');
  const label = opts.underscoreLabels ? UNDERSCORE_LABEL_RE : LABEL_RE;
  if (labels.length < 2 || !labels.every((l) => label.test(l)) || !/^[a-z]{2,63}$/.test(labels[labels.length - 1]))
    return fail('Enter a host name like cname.vercel-dns.com.');
  if (h === 'podu.dev' || h.endsWith('.podu.dev')) return fail("A pod can't point at another podu.dev address.");
  return OK;
}

/** Podu creates IPv4 (A) records only, never IPv6 ones. */
export const IPV4_ONLY = 'Podu supports IPv4 only. Use an A record (IPv4) or a CNAME.';

/** True for anything that reads as an IPv6 address (zone ids included), so it gets the IPv4-only message. */
export const looksIpv6 = (v: string): boolean => v.includes(':') && ipaddr.IPv6.isValid(v);

export function validatePublicIp(ip: string): Result {
  if (looksIpv6(ip)) return fail(IPV4_ONLY);
  if (!ipaddr.IPv4.isValid(ip)) return fail('Enter a valid IP address.');
  if (!ipaddr.IPv4.isValidFourPartDecimal(ip)) return fail('Enter the IP address in its usual form, like 8.8.8.8.');
  if (ipaddr.parse(ip).range() !== 'unicast') return fail("That isn't a public address. Use your server's public IP.");
  return OK;
}

export type MxEntry = { priority: number; host: string };

/** An approved email request adds 1 to this many mail servers (MX records). */
export const MAX_MX_RECORDS = 5;
/** Own nameservers: from NS_MIN to NS_MAX distinct host names. */
export const NS_MIN = 2;
export const NS_MAX = 6;
/**
 * One TXT value: 1 to this many printable ASCII characters. Longer than one 255-octet DNS character-string
 * (RFC 1035 §3.3, https://www.rfc-editor.org/rfc/rfc1035.txt) so a DKIM key fits: the Azure provider splits a value into
 * 255-character strings, which resolvers join (RFC 7208 §3.3). Spaceship takes one string of up to 65535 characters
 * (TxtResourceRecordCreateOrUpdateItem.value, https://docs.spaceship.dev/).
 */
export const TXT_VALUE_MAX = 2048;

/** 1–MAX_MX_RECORDS mail servers on the pod name: whole-number priority 0–65535, a distinct host name (never an IP, never podu.dev). */
export function validateMx(list: MxEntry[]): Result {
  if (list.length < 1 || list.length > MAX_MX_RECORDS) return fail(`Add 1 to ${MAX_MX_RECORDS} MX records.`);
  for (const { priority, host } of list) {
    if (!Number.isInteger(priority) || priority < 0 || priority > 65535) return fail('An MX priority is a whole number from 0 to 65535.');
    const h = canonicalHost(host);
    if (ipaddr.isValid(h)) return fail('An MX record points at a host name, not an IP address.');
    if (h === 'podu.dev' || h.endsWith('.podu.dev')) return fail("A mail server can't be a podu.dev address.");
    if (!validateHostname(h).ok) return fail('Enter the mail server as a host name like mail.example.com.');
  }
  const hosts = list.map((m) => canonicalHost(m.host));
  if (new Set(hosts).size !== hosts.length) return fail('Each mail server must be different.');
  return OK;
}

export function validateTxtValue(v: string): Result {
  if (!v || v.length > TXT_VALUE_MAX) return fail(`A TXT value must be 1–${TXT_VALUE_MAX} characters.`);
  // Printable ASCII only (0x20-0x7E): no control characters, no Unicode that DNS tools render differently.
  if (!/^[\x20-\x7e]+$/.test(v)) return fail('A TXT value can use only printable ASCII characters (letters, digits, spaces and symbols like = . - _ :).');
  return OK;
}

export function validateNameservers(list: string[]): Result {
  const hosts = list.map((h) => h.trim().toLowerCase().replace(/\.$/, ''));
  if (hosts.length < NS_MIN || hosts.length > NS_MAX) return fail(`Enter ${NS_MIN} to ${NS_MAX} nameservers.`);
  if (new Set(hosts).size !== hosts.length) return fail('Each nameserver must be different.');
  for (const h of hosts) {
    const r = validateHostname(h);
    if (!r.ok) return h.endsWith('podu.dev') ? fail("Nameservers can't be under podu.dev.") : fail('Each nameserver must be a host name like ns1.example.com.');
  }
  return OK;
}
