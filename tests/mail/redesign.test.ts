import { describe, expect, it } from 'vitest';
import * as t from '@/lib/mail/templates';
import { escapeHtml } from '@/lib/mail/layout';
import { renderAppPreviews } from '../../scripts/lib/email-previews';

// Every app template and branch (the preview samples), checked against the approved mail design.

const WHY = {
  pod: "You got this because it's about a pod in your Podu account.",
  account: "You got this because it's about your Podu account.",
  admin: "Sent to Podu's admin address.",
};
const TONE = { pea: '#167A3E', bridge: '#6B4FD8', danger: '#B93A0B', muted: '#55635B' };
const A = 'alice-portfolio.podu.dev';
const FORBIDDEN = ['Mahabub', 'Instructorium', 'Or open this link', 'Or copy this link', 'free subdomains for developers'];

type Expect = { status: string; tone: keyof typeof TONE; head: string | null; why: keyof typeof WHY; facts?: string[]; button?: string };
const EXPECT: Record<string, Expect> = {
  podLive: { status: 'Live', tone: 'pea', head: A, why: 'pod', button: 'Open My Pods' },
  podNotReaching: { status: "Can't reach target", tone: 'danger', head: A, why: 'pod', facts: ['Failing since: 20 November 2026'], button: 'Open My Pods' },
  inactiveWarning: { status: 'Release on 9 December', tone: 'danger', head: A, why: 'pod', facts: ['Release date: 9 December 2026', 'Unreachable for: 90 days'], button: 'Open My Pods' },
  'podReleased-dangling': { status: 'Released', tone: 'muted', head: A, why: 'pod', button: 'Claim a pod' },
  'podReleased-dangling-pending': { status: 'Released', tone: 'muted', head: A, why: 'pod', button: 'Claim a pod' },
  'podReleased-inactive': { status: 'Released', tone: 'muted', head: A, why: 'pod', button: 'Claim a pod' },
  podReserved: { status: 'Reserved', tone: 'bridge', head: A, why: 'pod', facts: ['Point by: 8 December 2026', 'Counts: CNAME or A record'], button: 'Point your pod' },
  'podReserved-approved-note': { status: 'Reserved', tone: 'bridge', head: A, why: 'pod', facts: ['Point by: 8 December 2026'], button: 'Point your pod' },
  'reserveReminder-7': { status: '7 days left', tone: 'bridge', head: A, why: 'pod', button: 'Point your pod' },
  'reserveReminder-1': { status: '1 day left', tone: 'danger', head: A, why: 'pod', button: 'Point your pod' },
  reserveReleased: { status: 'Released', tone: 'muted', head: A, why: 'pod', button: 'Claim it again' },
  'reserveReleased-pending': { status: 'Released', tone: 'muted', head: A, why: 'pod', button: 'Claim it again' },
  podTakenDown: { status: 'Taken down', tone: 'danger', head: A, why: 'pod' },
  accountBanned: { status: 'Account banned', tone: 'danger', head: 'GitHub @alice', why: 'account', facts: [`Pods taken down: ${A}, alice-docs.podu.dev`] },
  'accountBanned-no-pods': { status: 'Account banned', tone: 'danger', head: 'GitHub @alice', why: 'account' },
  providerLinked: {
    status: 'Sign-in added',
    tone: 'bridge',
    head: null,
    why: 'account',
    facts: ['Account: GitLab @alice', 'Linked: 1 March 2027, 12:34 UTC'],
    button: 'Open My Pods',
  },
  'nsDecision-approved': { status: 'Approved', tone: 'pea', head: A, why: 'pod', button: 'Open My Pods' },
  'nsDecision-rejected': { status: 'Not approved', tone: 'muted', head: A, why: 'pod', button: 'Open My Pods' },
  'mxDecision-approved': { status: 'Approved', tone: 'pea', head: A, why: 'pod', button: 'Open your pod' },
  'mxDecision-rejected': { status: 'Not approved', tone: 'muted', head: A, why: 'pod', button: 'Open My Pods' },
  'nameDecision-approved': { status: 'Approved', tone: 'pea', head: A, why: 'pod', button: 'Open My Pods' },
  'nameDecision-rejected': { status: 'Not approved', tone: 'muted', head: A, why: 'account', button: 'Claim a pod' },
  adminNsRequest: { status: 'Admin', tone: 'bridge', head: A, why: 'admin', facts: ['From: GitHub @alice', 'Nameservers: ns1.example-dns.net, ns2.example-dns.net'], button: 'Review in Admin' },
  adminMxRequest: { status: 'Admin', tone: 'bridge', head: A, why: 'admin', facts: ['From: GitHub @alice', 'Provider: Zoho Mail', 'Mail servers: 10 mx.zoho.eu, 20 mx2.zoho.eu'], button: 'Review in Admin' },
  adminNameRequest: { status: 'Admin', tone: 'bridge', head: A, why: 'admin', facts: ['From: GitHub @alice'], button: 'Review in Admin' },
  adminSafeBrowsing: { status: 'Admin alert', tone: 'danger', head: A, why: 'admin', facts: ['Target: alice.github.io'], button: 'Review in Admin' },
  adminAiFlag: {
    status: 'Admin alert',
    tone: 'danger',
    head: A,
    why: 'admin',
    facts: ['Verdict: Phishing', 'Brand: Example Bank', 'Reason: A bank sign-in form that posts to another host.', 'Page: https://alice-portfolio.podu.dev/'],
    button: 'Review in Admin',
  },
  adminSyncCap: { status: 'Admin alert', tone: 'danger', head: null, why: 'admin', facts: ['Records to delete: 42'], button: 'Open Admin' },
  adminSharedTxtRefused: { status: 'Admin alert', tone: 'danger', head: '_vercel.podu.dev', why: 'admin', button: 'Open Admin' },
  'adminDeskGaveUp-1': { status: 'Admin alert', tone: 'danger', head: null, why: 'admin', facts: [`Report 1042: ${A}  http_400 (https://dash.podu.dev/admin/reports/1042)`], button: 'Open reports' },
  'adminDeskGaveUp-3': {
    status: 'Admin alert',
    tone: 'danger',
    head: null,
    why: 'admin',
    facts: [
      `Report 1042: ${A}  http_400 (https://dash.podu.dev/admin/reports/1042)`,
      'Report 1043: timeout (https://dash.podu.dev/admin/reports/1043)',
      'Report 1047: bob.podu.dev  http_500 (https://dash.podu.dev/admin/reports/1047)',
    ],
    button: 'Open reports',
  },
  adminDeskUnauthorized: { status: 'Admin alert', tone: 'danger', head: null, why: 'admin' },
  mailTest: { status: 'Admin', tone: 'bridge', head: null, why: 'admin', button: 'Open Admin › Email' },
  adminSignIn: { status: 'Admin alert', tone: 'danger', head: null, why: 'admin', facts: ['Account: GitHub @alice', 'Signed in: 1 March 2027, 12:34 UTC', 'Two-factor: On'] },
  'adminSignIn-two-factor-not-reported': {
    status: 'Admin alert',
    tone: 'danger',
    head: null,
    why: 'admin',
    facts: ['Account: GitHub @alice', 'Signed in: 1 March 2027, 12:34 UTC', 'Two-factor: Not reported', 'GitHub did not report two-factor status for this account.'],
  },
};

const footerHtml = (html: string) => /<tr><td style="padding:16px 30px 0;[^"]*">([\s\S]*?)<\/td><\/tr>/.exec(html)?.[1] ?? '';
const textFooter = (why: string) =>
  `\n\n--\n${why}\nSupport: support@podu.dev\nPrivacy: https://www.podu.dev/privacy\nTerms: https://www.podu.dev/terms`;
const count = (s: string, part: string) => s.split(part).length - 1;

describe('mail redesign: every template and branch', () => {
  const previews = renderAppPreviews();

  it('covers every preview sample (35) and nothing else', () => {
    expect(previews).toHaveLength(35);
    expect(previews.map((p) => p.name.replace(/^app-/, '')).sort()).toEqual(Object.keys(EXPECT).sort());
  });

  it.each(previews.map((p) => [p.name, p] as const))('%s', (_name, p) => {
    const e = EXPECT[p.name.replace(/^app-/, '')];
    for (const s of [p.subject, p.text, p.html]) for (const bad of FORBIDDEN) expect(s).not.toContain(bad);
    expect(p.html).not.toMatch(/<style/i);
    expect(p.html).not.toContain('www.podu.dev"');

    // Footer: exactly two lines in HTML (why; support, Privacy, Terms) and the "--" block at the end of the text.
    const foot = footerHtml(p.html);
    const lines = [...foot.matchAll(/<p [^>]*>(.*?)<\/p>/g)].map((m) => m[1]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(escapeHtml(WHY[e.why]));
    expect([...lines[1].matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]])).toEqual([
      ['mailto:support@podu.dev', 'support@podu.dev'],
      ['https://www.podu.dev/privacy', 'Privacy'],
      ['https://www.podu.dev/terms', 'Terms'],
    ]);
    expect(lines[1].replace(/<a [^>]*>[^<]*<\/a>/g, '')).toBe('');
    expect(p.text.endsWith(textFooter(WHY[e.why]))).toBe(true);
    expect(count(p.text, '\n--\n')).toBe(1);

    // Status line and head.
    expect(p.html).toContain(`<p style="margin:0 0 6px;color:${TONE[e.tone]};`);
    expect(p.html).toMatch(new RegExp(`<span style="display:inline-block;[^"]*"></span>${escapeHtml(e.status)}</p>`));
    if (e.head) expect(p.text.startsWith(`${e.status}: ${e.head}\n\n`)).toBe(true);
    else expect(p.text.startsWith(`${e.status}:`)).toBe(false);

    // Facts.
    for (const f of e.facts ?? []) expect(p.text).toContain(f);
    if (e.facts) expect(p.html).toContain('border-collapse:collapse;margin:4px 0 18px;');
    else expect(p.html).not.toContain('border-collapse:collapse;margin:4px 0 18px;');

    // Button: the URL appears once in the HTML (the href), never printed; the text has "Label: URL".
    const btn = /<td bgcolor="#34C46A"[^>]*><a href="([^"]*)"[^>]*>([^<]*)<\/a>/.exec(p.html);
    if (e.button) {
      expect(btn).not.toBeNull();
      const [, url, label] = btn!;
      expect(label).toBe(escapeHtml(e.button));
      expect(count(p.html, `"${url}"`)).toBe(1);
      expect(p.html).not.toContain(`>${url}`);
      expect(p.text).toContain(`\n\n${e.button}: ${url.replace(/&amp;/g, '&')}\n\n`);
    } else {
      expect(btn).toBeNull();
    }
  });
});

// Fact values set in the mono stack, as on the approved page: dates, numbers, hosts and addresses.
const MONO_LABELS = ['Failing since', 'Release date', 'Unreachable for', 'Point by', 'Nameservers', 'Mail servers', 'Target', 'Records to delete', 'Pods taken down', 'Linked', 'Signed in', 'Page'];
const PLAIN_LABELS = ['Counts', 'From', 'Provider', 'Account', 'Two-factor', 'Verdict', 'Brand', 'Reason'];

describe('mail redesign: mono fact values', () => {
  const rows = renderAppPreviews().flatMap((p) =>
    [...p.html.matchAll(/<tr><td width="34%" style="[^"]*">(.*?)<\/td><td style="([^"]*)">/g)].map((m) => ({
      label: m[1].replace(/<[^>]*>/g, ''),
      mono: m[2].includes('font-family:ui-monospace'),
    })),
  );

  it.each(MONO_LABELS)('%s is mono', (label) => {
    const found = rows.filter((r) => r.label === label);
    expect(found.length).toBeGreaterThan(0);
    for (const r of found) expect(r.mono).toBe(true);
  });

  it.each(PLAIN_LABELS)('%s is not mono', (label) => {
    const found = rows.filter((r) => r.label === label);
    expect(found.length).toBeGreaterThan(0);
    for (const r of found) expect(r.mono).toBe(false);
  });

  it('every fact row is one of the above, or a report link (mono)', () => {
    for (const r of rows) {
      if (/^Report \d+$/.test(r.label)) expect(r.mono).toBe(true);
      else expect([...MONO_LABELS, ...PLAIN_LABELS]).toContain(r.label);
    }
  });
});

describe('mail redesign: hostile input is escaped in HTML and cleaned in subjects and headings', () => {
  const H = `<script>x</script> "q" 'a' & b\u202E\r\nnext`;
  const N = 'alice';
  const d = new Date('2026-12-08T09:00:00Z');
  const mails: [field: string, mail: t.MailContent][] = [
    ['name', t.podLive(H)],
    ['note', t.podReserved(N, d, { approved: true, note: H })],
    ['reason (takedown)', t.podTakenDown(N, H)],
    ['appeal address', t.podTakenDown(N, 'x', H)],
    ['reason, login (ban)', t.accountBanned(H, H, [H])],
    ['note (ns)', t.nsDecision(N, false, H)],
    ['note (mx)', t.mxDecision(N, true, H)],
    ['note (name)', t.nameDecision(N, false, H)],
    ['login, nameservers, reason', t.adminNsRequest(H, H, [H], H)],
    ['login, provider, mail server host, reason', t.adminMxRequest(N, H, H, [{ priority: 10, host: H }], H)],
    ['login, reason (name request)', t.adminNameRequest(H, H, H)],
    ['target', t.adminSafeBrowsing(H, H)],
    ['brand, reason, page', t.adminAiFlag(H, { at: '2027-03-01T12:00:00.000Z', verdict: 'suspicious', brand: H, reason: H, url: H })],
    ['label', t.adminSharedTxtRefused(H)],
    ['lastError, pod name', t.adminDeskGaveUp([{ reportId: 7, podName: H, lastError: H }])],
  ];

  it.each(mails)('%s', (_field, m) => {
    expect(m.html).not.toContain('<script');
    expect(m.html).toContain('&lt;script&gt;x&lt;/script&gt; &quot;q&quot; &#39;a&#39; &amp; b');
    expect(m.html).not.toContain(' "q" ');
    for (const s of [m.subject, m.html, m.text]) {
      expect(s).not.toContain('\u202E');
      expect(s).not.toContain('\r');
    }
    // Subjects and headings are one line.
    expect(m.subject).not.toContain('\n');
    const h1 = /<h1[^>]*>([^<]*)<\/h1>/.exec(m.html)?.[1] ?? '';
    expect(h1).not.toContain('\n');
    expect(m.html.match(/<title>[^<]*<\/title>/)?.[0]).not.toContain('\n');
    // Plain text keeps the readable characters.
    expect(m.text).toContain(`<script>x</script> "q" 'a' & b`);
  });

  it('the name in a subject is escaped in the title and the address head', () => {
    const m = t.podLive(H);
    expect(m.subject).toBe(`<script>x</script> "q" 'a' & b next.podu.dev is live`);
    expect(m.html).toContain('<title>&lt;script&gt;x&lt;/script&gt; &quot;q&quot; &#39;a&#39; &amp; b next.podu.dev is live</title>');
    expect(m.html).toContain('<span style="color:#167A3E;">&lt;script&gt;x&lt;/script&gt; &quot;q&quot; &#39;a&#39; &amp; b next</span><span style="color:#55635B;">.podu.dev</span>');
  });
});
