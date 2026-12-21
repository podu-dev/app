/** The Rules limits and request checklists exported for the static site, checked as data. Was tests/ui/rules-limits. */
import { describe, expect, it } from 'vitest';
import { LIMIT_NUMBERS, LIMIT_ROWS, REQUEST_CHECKLISTS, REQUEST_REVIEW } from '@/content/site/rules/limits';
import { plainText } from '@/content/policies/inline';
import { LIMITS } from '@/lib/pods/constants';
import { MAX_AT_TXT, MAX_A_RECORDS, MAX_DKIM, MAX_TXT_NAMES, TXT_LABEL_MAX, TXT_LABEL_RE, TXT_SET_CHARS_MAX, validateRecords } from '@/lib/pods/records';
import { SHARED_TXT_CHANGES_PER_HOUR, SHARED_TXT_PER_POD, SHARED_TXT_TTL_DAYS } from '@/lib/pods/shared-presets';
import { MAX_MX_RECORDS, NS_MAX, NS_MIN, TXT_VALUE_MAX, validateMx, validateNameservers, validateTxtValue } from '@/lib/pods/validate';
import { MAX_OPEN_NAME_REQUESTS, REQUEST_REASON_MAX, REQUEST_REASON_MIN } from '@/lib/requests/constants';
import { checkReason } from '@/lib/requests/shared';
import { PROVIDER_MAX, PROVIDER_MIN, checkProviderName } from '@/lib/requests/mx-rules';

const cell = (what: string) => {
  const row = LIMIT_ROWS.find((r) => r.what === what);
  if (!row) throw new Error(`no row ${what}`);
  return plainText(row.limit);
};

describe('Rules: limits table', () => {
  it('shows the numbers the code enforces', () => {
    expect(cell('Pods per person')).toContain(`${LIMITS.podsPerUser} by default`);
    expect(cell('Sign-in account age')).toContain(`At least ${LIMITS.minAccountAgeDays} days`);
    expect(cell('Sign-in account age')).toContain('GitHub or GitLab');
    expect(cell('Pod changes')).toContain(`${LIMITS.changesPerHour} per hour`);
    expect(cell('Pointing at your server (A)')).toContain(`One or ${MAX_A_RECORDS} public IPv4 addresses`);
    expect(cell('TXT names')).toContain(`Up to ${MAX_TXT_NAMES} per pod`);
    expect(cell('TXT names')).toContain('Podu sets the name');
    expect(cell('TXT names')).toContain('or pick Custom TXT record and type it yourself');
    expect(cell('TXT names')).toContain('Names Podu uses, like _vercel and _psl, can’t be added.');
    expect(cell('TXT values')).toContain(`Up to ${TXT_VALUE_MAX} printable ASCII characters`);
    expect(cell('Email (MX)')).toContain(`Up to ${MAX_MX_RECORDS} mail servers, on request`);
    expect(cell('Own nameservers (NS)')).toContain(`${NS_MIN} to ${NS_MAX} nameservers, on request`);
    expect(cell('Request reason')).toContain(`${REQUEST_REASON_MIN} to ${REQUEST_REASON_MAX} characters`);
    expect(cell('Email provider name')).toContain(`${PROVIDER_MIN} to ${PROVIDER_MAX} characters`);
    expect(cell('Open requests')).toContain(`up to ${MAX_OPEN_NAME_REQUESTS} open name requests`);
  });

  it('shows the TXT, email authentication and host verification limits', () => {
    expect(cell('TXT on the pod name')).toContain(`Up to ${MAX_AT_TXT} values`);
    expect(cell('TXT on the pod name')).toContain('own server (A records) only');
    expect(cell('TXT names')).toContain('_dmarc and DKIM names come only through email authentication');
    expect(cell('TXT values')).toContain(`${TXT_SET_CHARS_MAX} characters for all values on one name`);
    const auth = cell('Email authentication');
    expect(auth).toContain(`SPF, DMARC and up to ${MAX_DKIM} DKIM selectors`);
    expect(auth).toContain('only while the pod has approved email (MX)');
    expect(auth).toContain('The same goes for mail names like _mta-sts. SPF goes on the pod name only.');
    const vercel = cell('Vercel verification');
    expect(vercel).toContain(`Up to ${SHARED_TXT_PER_POD} values per pod`);
    expect(vercel).toContain(`removed after ${SHARED_TXT_TTL_DAYS} days`);
    expect(vercel).toContain(`${SHARED_TXT_CHANGES_PER_HOUR} changes per hour`);
    expect(cell('Other names')).toContain('No other sub-names and no wildcards');
  });

  it('no number in the table or the checklists is typed by hand', () => {
    const texts = [
      ...LIMIT_ROWS.map((r) => r.limit),
      ...REQUEST_CHECKLISTS.flatMap((c) => [...c.accepted, ...c.refused, c.after]),
    ].map((t) => plainText(t).replace(/IPv[46]/g, ''));
    for (const t of texts) {
      for (const m of t.matchAll(/\d+/g)) expect(LIMIT_NUMBERS, `${m[0]} in "${t}"`).toContain(Number(m[0]));
    }
  });

  it('the constants are the ones the validators enforce', () => {
    const a = (n: number) => Array.from({ length: n }, (_, i) => `8.8.8.${i + 1}`);
    expect(validateRecords({ '@': { A: a(MAX_A_RECORDS) } }).ok).toBe(true);
    expect(validateRecords({ '@': { A: a(MAX_A_RECORDS + 1) } }).ok).toBe(false);
    const txt = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`_t${i}`, { TXT: ['x'] }]));
    expect(validateRecords({ '@': { CNAME: 'a.example.com' }, ...txt(MAX_TXT_NAMES) }).ok).toBe(true);
    expect(validateRecords({ '@': { CNAME: 'a.example.com' }, ...txt(MAX_TXT_NAMES + 1) }).ok).toBe(false);
    expect(TXT_LABEL_RE.test(`_${'a'.repeat(TXT_LABEL_MAX - 1)}`)).toBe(true);
    expect(TXT_LABEL_RE.test(`_${'a'.repeat(TXT_LABEL_MAX)}`)).toBe(false);
    expect(validateTxtValue('x'.repeat(TXT_VALUE_MAX)).ok).toBe(true);
    expect(validateTxtValue('x'.repeat(TXT_VALUE_MAX + 1)).ok).toBe(false);
    const mx = (n: number) => Array.from({ length: n }, (_, i) => ({ priority: 10, host: `mx${i}.example.com` }));
    expect(validateMx(mx(MAX_MX_RECORDS)).ok).toBe(true);
    expect(validateMx(mx(MAX_MX_RECORDS + 1)).ok).toBe(false);
    const ns = (n: number) => Array.from({ length: n }, (_, i) => `ns${i}.example.com`);
    expect(validateNameservers(ns(NS_MIN)).ok).toBe(true);
    expect(validateNameservers(ns(NS_MIN - 1)).ok).toBe(false);
    expect(validateNameservers(ns(NS_MAX)).ok).toBe(true);
    expect(validateNameservers(ns(NS_MAX + 1)).ok).toBe(false);
    expect('reason' in checkReason('x'.repeat(REQUEST_REASON_MIN))).toBe(true);
    expect('reason' in checkReason('x'.repeat(REQUEST_REASON_MIN - 1))).toBe(false);
    expect('reason' in checkReason('x'.repeat(REQUEST_REASON_MAX))).toBe(true);
    expect('reason' in checkReason('x'.repeat(REQUEST_REASON_MAX + 1))).toBe(false);
    expect(checkProviderName('x'.repeat(PROVIDER_MIN)).ok).toBe(true);
    expect(checkProviderName('x'.repeat(PROVIDER_MAX + 1)).ok).toBe(false);
  });
});

describe('Rules: email and nameserver requests', () => {
  it('an accepted and a refused list for NS and for email', () => {
    expect(REQUEST_CHECKLISTS.map((c) => c.title)).toEqual(['Own nameservers (NS)', 'Email (MX)']);
    for (const c of REQUEST_CHECKLISTS) {
      expect(c.accepted.length, c.id).toBeGreaterThan(0);
      expect(c.refused.length, c.id).toBeGreaterThan(0);
    }
  });

  it('refuses only on technical checks, a ban or takedown, or a brand or trademark name', () => {
    const brand = 'A pod name tied to a well-known brand or trademark (for example Microsoft, Google or GitHub). A person checks this by hand.';
    expect(REQUEST_REVIEW).toContain('approved unless the pod name is tied to a well-known brand or trademark');
    for (const c of REQUEST_CHECKLISTS) {
      expect(c.refused, c.id).toContain(brand);
      expect(c.refused, c.id).toContain('A banned account, or a pod that is taken down.');
      expect(c.refused.join(' '), c.id).not.toMatch(/a reason that does not say|hide names|meant for spam/i);
      expect(c.accepted.join(' '), c.id).not.toMatch(/that says what/i);
      expect(c.accepted.join(' '), c.id).toContain('which helps the reviewer');
      expect(c.after, c.id).toMatch(/^Once approved, it stays while you keep the pod, unless the pod is taken down under the \[Acceptable Use Policy\]\(\/acceptable-use\)\. /);
    }
    const [ns, mx] = REQUEST_CHECKLISTS;
    expect(ns.after).toContain('NS replaces all other records on the pod');
    expect(ns.after).toContain('Switch back to normal records any time');
    expect(mx.after).toContain('You can remove them yourself in My Pods');
    expect(mx.after).toContain('Removing email also removes its SPF, DMARC and DKIM records, and mail names like _mta-sts.');
    // Send-only services (like Amazon SES) also need the email records, so the checklist says to request email first.
    expect(mx.after).toContain('Send-only mail services (like Amazon SES) need these records too, so request email first even if you only send mail.');
  });

  it('states no review time it cannot keep', () => {
    const text = [REQUEST_REVIEW, ...REQUEST_CHECKLISTS.flatMap((c) => [...c.accepted, ...c.refused, c.after])].join(' ');
    expect(text).not.toMatch(/working days|within \d+ (hours|days)/i);
  });
});
