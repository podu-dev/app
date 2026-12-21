import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as t from '@/lib/mail/templates';
import { escapeHtml, renderMail, type MailLayout } from '@/lib/mail/layout';

const N = 'alice-portfolio';
// A date with a short month name keeps the longest subject (the release warning) inside 60 characters.
const d = new Date('2027-03-15T12:00:00Z');
// At least 65px wide, so auto dark modes leave the logo alone.
const LOGO = '<img src="https://www.podu.dev/podu-email-wordmark.png" width="65" height="31" alt="Podu" style="display:block;width:65px;height:31px;';
const WHY = {
  pod: "You got this because it's about a pod in your Podu account.",
  account: "You got this because it's about your Podu account.",
  admin: "Sent to Podu's admin address.",
};
const desk = (n: number): t.DeskGaveUp[] =>
  Array.from({ length: n }, (_, i) => ({ reportId: 100 + i, podName: i % 2 ? null : N, lastError: i % 3 ? 'http_400' : null }));

type Case = [name: string, mail: () => t.MailContent, why: keyof typeof WHY];
const cases: Case[] = [
  ['podLive', () => t.podLive(N), 'pod'],
  ['podNotReaching', () => t.podNotReaching(N, d), 'pod'],
  ['inactiveWarning', () => t.inactiveWarning(N, d), 'pod'],
  ['podReleased dangling', () => t.podReleased(N, 'dangling'), 'pod'],
  ['podReleased inactive pending', () => t.podReleased(N, 'inactive', { pending: true }), 'pod'],
  ['podReserved', () => t.podReserved(N, d), 'pod'],
  ['podReserved approved with note', () => t.podReserved(N, d, { approved: true, note: 'Enjoy the name' }), 'pod'],
  ['reserveReminder 7', () => t.reserveReminder(N, 7, d), 'pod'],
  ['reserveReminder 1', () => t.reserveReminder(N, 1, d), 'pod'],
  ['reserveReleased', () => t.reserveReleased(N), 'pod'],
  ['reserveReleased pending', () => t.reserveReleased(N, { pending: true }), 'pod'],
  ['podTakenDown', () => t.podTakenDown(N, 'Phishing page'), 'pod'],
  ['accountBanned with pods', () => t.accountBanned('octo', 'Repeated phishing', [N, 'bob']), 'account'],
  ['accountBanned no pods', () => t.accountBanned('octo', 'Spam', []), 'account'],
  ['nsDecision approved', () => t.nsDecision(N, true, 'Looks good'), 'pod'],
  ['nsDecision rejected', () => t.nsDecision(N, false, 'Nameservers do not answer'), 'pod'],
  ['mxDecision approved', () => t.mxDecision(N, true), 'pod'],
  ['mxDecision rejected', () => t.mxDecision(N, false, 'The mail servers do not answer'), 'pod'],
  ['nameDecision approved', () => t.nameDecision(N, true, 'Enjoy'), 'pod'],
  ['nameDecision rejected', () => t.nameDecision(N, false, 'Tied to a well-known brand'), 'account'],
  ['adminNsRequest', () => t.adminNsRequest(N, 'octo', ['ns1.example.net', 'ns2.example.net'], 'I run my own DNS\nfor tests'), 'admin'],
  ['adminMxRequest', () => t.adminMxRequest(N, 'octo', 'Mail Co', [{ priority: 10, host: 'mx1.example.net' }, { priority: 20, host: 'mx2.example.net' }], 'Mail for the project'), 'admin'],
  ['adminNameRequest', () => t.adminNameRequest(N, 'octo', 'My project is called this'), 'admin'],
  ['adminSafeBrowsing', () => t.adminSafeBrowsing(N, 'bad.example.com'), 'admin'],
  ['adminAiFlag', () => t.adminAiFlag(N, { at: '2027-03-01T12:00:00.000Z', verdict: 'phishing', reason: 'A sign-in form posting elsewhere.', url: 'https://alice-portfolio.podu.dev/' }), 'admin'],
  ['adminSyncCap', () => t.adminSyncCap(42), 'admin'],
  ['adminSharedTxtRefused', () => t.adminSharedTxtRefused('_vercel'), 'admin'],
  ['adminDeskGaveUp 1', () => t.adminDeskGaveUp(desk(1)), 'admin'],
  ['adminDeskGaveUp 25', () => t.adminDeskGaveUp(desk(25)), 'admin'],
  ['adminDeskUnauthorized', () => t.adminDeskUnauthorized(), 'admin'],
  ['mailTest', () => t.mailTest(), 'admin'],
];

const ALLOWED_CAPS = new Set(['DNS', 'CNAME', 'TXT', 'MX', 'NS', 'HTTP', 'HTTPS', 'URL', 'SPF', 'DKIM', 'DMARC']);
const SPAM = [/guarantee/i, /act now/i, /urgent/i, /click here/i, /100%/, /winner/i];
// "free" as a sales word; "the name is free again" is a plain fact about a released name.
const SALES_FREE = /\bfree (subdomains?|pods?|names?|of charge|forever|today|trial)\b|\bfor free\b|\btotally free\b/i;
const heading = (html: string) => /<h1[^>]*>([^<]*)<\/h1>/.exec(html)?.[1] ?? '';
const body = (text: string) => text.slice(0, text.indexOf('\n\n--\n'));
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
const buttonUrl = (html: string) => /<td bgcolor="#34C46A"[^>]*><a href="([^"]*)"/.exec(html)?.[1].replace(/&amp;/g, '&');

beforeEach(() => {
  vi.stubEnv('AUTH_URL', 'https://dash.podu.dev');
  vi.stubEnv('PUBLIC_SITE_URL', 'https://www.podu.dev');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('mail layout: every template', () => {
  it.each(cases)('%s: html and plain text, footer, logo, links, safe markup', (_name, make, why) => {
    const m = make();
    expect(m.html.trim()).not.toBe('');
    expect(m.text.trim()).not.toBe('');

    // HTML document and layout.
    expect(m.html.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
    expect(m.html).toContain('<meta charset="utf-8">');
    expect(m.html).toContain('<meta name="viewport"');
    expect(m.html).toContain(`<title>${escapeHtml(m.subject)}</title>`);
    expect(m.html).toContain(LOGO);
    expect(m.html).toContain('bgcolor="#0F1B16"');
    expect(m.html).toContain('style="width:100%;max-width:560px;"');
    for (const table of m.html.match(/<table[^>]*>/g)!) expect(table).toContain('role="presentation"');
    for (const bad of [/<script/i, /<style/i, /<svg/i, /<form/i, /background-image/i, /color-scheme/i, /class=/i, /position:/i, /display:\s*(flex|grid)/i, /<link/i])
      expect(m.html).not.toMatch(bad);
    expect(m.html.match(/<img/g)).toHaveLength(1);

    // Footer: the why line, then support, Privacy and Terms.
    expect(m.html).toContain(`>${escapeHtml(WHY[why])}</p>`);
    expect(m.html).toContain('href="mailto:support@podu.dev"');
    expect(m.html).toContain('href="https://www.podu.dev/privacy"');
    expect(m.html).toContain('href="https://www.podu.dev/terms"');
    expect(m.text.endsWith(`\n\n--\n${WHY[why]}\nSupport: support@podu.dev\nPrivacy: https://www.podu.dev/privacy\nTerms: https://www.podu.dev/terms`)).toBe(true);

    // Links: https on Podu's own hosts only, apart from the support mailto.
    for (const href of hrefs(m.html)) {
      if (href === 'mailto:support@podu.dev') continue;
      const u = new URL(href);
      expect(u.protocol).toBe('https:');
      expect(['dash.podu.dev', 'www.podu.dev']).toContain(u.hostname);
    }

    // Button: at most one; its URL is only in the href in HTML, and printed in the text.
    const buttons = m.html.match(/<td bgcolor="#34C46A"/g) ?? [];
    expect(buttons.length).toBeLessThanOrEqual(1);
    expect(m.html).not.toContain('Or open this link');
    const url = buttonUrl(m.html);
    if (url) {
      expect(m.html).not.toContain(`>${escapeHtml(url)}<`);
      expect(m.text).toContain(`: ${url}`);
    }

    // Plain text is plain.
    expect(m.text).not.toMatch(/<\/?[a-z][^>]*>/i);
    expect(m.text).not.toMatch(/&(#\d+|#x[0-9a-f]+|[a-z]+);/i);

    // Subject and heading: short, calm, no spam words.
    const h = heading(m.html);
    expect(h).not.toBe('');
    expect(m.subject.length).toBeLessThanOrEqual(60);
    expect(m.subject).not.toMatch(/[\r\n]/);
    for (const s of [m.subject, h]) {
      expect(s).not.toContain('!');
      expect(s).not.toMatch(/\bfree\b/i);
    }
    for (const s of [m.subject, h, body(m.text)]) {
      for (const word of s.match(/\b[A-Z][A-Z]{3,}\b/g) ?? []) expect(ALLOWED_CAPS.has(word) || /_/.test(word), word).toBe(true);
      for (const re of SPAM) expect(s).not.toMatch(re);
      expect(s).not.toMatch(SALES_FREE);
      expect(s).not.toContain('!');
    }
  });

  it('subjects and headings follow the copy', () => {
    expect(t.podNotReaching(N, d).subject).toBe(`${N}.podu.dev isn't reaching its target`);
    expect(heading(t.podNotReaching(N, d).html)).toBe('We can&#39;t reach your pod&#39;s target');
    expect(t.inactiveWarning(N, d).subject).toBe(`${N}.podu.dev will be released on 15 March 2027`);
    expect(heading(t.inactiveWarning(N, d).html)).toBe('Your pod will be released on 15 March');
    expect(heading(t.podReserved(N, d).html)).toBe('Point your pod by 15 March');
    expect(heading(t.podReserved(N, d, { approved: true }).html)).toBe('Approved. Point your pod by 15 March');
    expect(heading(t.reserveReminder(N, 7, d).html)).toBe('7 days left to point your pod');
    expect(heading(t.reserveReminder(N, 1, d).html)).toBe('Last day to point your pod');
    expect(heading(t.accountBanned('octo', 'x', []).html)).toBe('We banned your Podu account');
    expect(heading(t.adminNsRequest(N, 'octo', [], 'x').html)).toBe('New nameserver request');
    expect(heading(t.adminMxRequest(N, 'octo', 'p', [], 'x').html)).toBe('New email (MX) request');
    expect(heading(t.adminNameRequest(N, 'octo', 'x').html)).toBe('New name request');
    expect(heading(t.mxDecision(N, true).html)).toBe('Your email records are set');
    expect(heading(t.mxDecision(N, false).html)).toBe('We didn&#39;t approve your email request');
    expect(heading(t.nsDecision(N, true).html)).toBe('Your nameservers are set');
    expect(heading(t.nsDecision(N, false).html)).toBe('We didn&#39;t approve your nameserver request');
    expect(heading(t.nameDecision(N, true).html)).toBe('The name is yours');
    expect(heading(t.nameDecision(N, false).html)).toBe('We didn&#39;t approve this name');
    expect(heading(t.adminSafeBrowsing(N, 'x').html)).toBe('Safe Browsing flagged a pod');
    expect(t.adminSafeBrowsing(N, 'x').text).toContain('Review in Admin: https://dash.podu.dev/admin\n');
    expect(heading(t.adminSharedTxtRefused('_vercel').html)).toBe('The shared TXT set wasn&#39;t written');
    expect(heading(t.adminSyncCap(1).html)).toBe('DNS sync deleted nothing');
    expect(heading(t.adminDeskUnauthorized().html)).toBe('Podu Desk answered 401');
    expect(heading(t.mailTest().html)).toBe('Podu can send mail');
    expect(t.adminDeskGaveUp(desk(1)).subject).toBe("Report 100 didn't reach Podu Desk");
    expect(t.adminDeskGaveUp(desk(25)).subject).toBe("25 reports didn't reach Podu Desk");
    expect(heading(t.adminDeskGaveUp(desk(25)).html)).toBe('25 reports didn&#39;t reach Podu Desk');
  });

  it('podReserved with a note: facts, button to the pod page, "Note from Podu" quote, approved wording', () => {
    const m = t.podReserved(N, d, { approved: true, note: 'Enjoy the name' });
    expect(m.text).toBe(
      [
        `Reserved: ${N}.podu.dev`,
        'Approved. Point your pod by 15 March',
        'Your request was approved. Add a CNAME or A record for your host before the date below, or the name is released.',
        'Point by: 15 March 2027',
        'Note from Podu: Enjoy the name',
        `Point your pod: https://dash.podu.dev/pods/${N}`,
        `--\n${WHY.pod}\nSupport: support@podu.dev\nPrivacy: https://www.podu.dev/privacy\nTerms: https://www.podu.dev/terms`,
      ].join('\n\n'),
    );
    expect(m.html).toContain('>Note from Podu</div>Enjoy the name</td>');
    expect(m.html).toContain(`<a href="https://dash.podu.dev/pods/${N}"`);
  });

  it('the pod address head: the name in green, .podu.dev muted; any other head all ink', () => {
    expect(t.podLive(N).html).toContain(`<span style="color:#167A3E;">${N}</span><span style="color:#55635B;">.podu.dev</span>`);
    const banned = t.accountBanned('octo', 'x', []);
    expect(banned.html).toMatch(/letter-spacing:-0\.3px;[^"]*">@octo<\/p>/);
    expect(banned.text.startsWith('Account banned: @octo\n\n')).toBe(true);
  });

  it('a mail with no head has no head line in the text and an 8px spacer instead of the hairline', () => {
    const m = t.mailTest();
    expect(m.text.startsWith('Podu can send mail\n\n')).toBe(true);
    expect(m.html).toContain('<div style="height:8px;');
    expect(m.html).not.toContain('border-top:1px solid #DCE3DC;height:0');
  });

  it('status: tone colours, and a ring for muted', () => {
    expect(t.podLive(N).html).toMatch(/<p style="margin:0 0 6px;color:#167A3E;[^"]*"><span style="display:inline-block;width:10px;height:10px;background-color:#167A3E;/);
    expect(t.podReserved(N, d).html).toContain('color:#6B4FD8;');
    expect(t.reserveReminder(N, 7, d).html).toMatch(/color:#6B4FD8;[^"]*"><span[^>]*><\/span>7 days left<\/p>/);
    expect(t.reserveReminder(N, 1, d).html).toMatch(/color:#B93A0B;[^"]*"><span[^>]*><\/span>1 day left<\/p>/);
    expect(t.reserveReleased(N).html).toContain('width:6px;height:6px;border:2px solid #55635B;background-color:transparent;');
    expect(t.nsDecision(N, false).html).toContain('border:2px solid #55635B;');
  });

  it('mails without an action have no button', () => {
    for (const m of [t.podTakenDown(N, 'x'), t.accountBanned('octo', 'x', []), t.adminDeskUnauthorized()]) {
      expect(buttonUrl(m.html)).toBeUndefined();
    }
  });

  it('podTakenDown and accountBanned: reason quote, then the appeal line after', () => {
    const m = t.podTakenDown(N, 'Phishing page');
    expect(m.text).toContain('Reason: Phishing page\n\nTo appeal, write to abuse@podu.dev within 30 days with the pod name and why. A person will review it and reply.\n\n--\n');
    const b = t.accountBanned('octo', 'Spam', [N, 'bob']);
    expect(b.text).toContain(`Pods taken down: ${N}.podu.dev, bob.podu.dev\n\nReason: Spam\n\nTo appeal, write to abuse@podu.dev within 30 days with your username and why.`);
    expect(b.html).toContain(`${N}.podu.dev<br>bob.podu.dev</td>`);
    expect(t.accountBanned('octo', 'Spam', []).text).not.toContain('Pods taken down');
  });

  it('adminDeskGaveUp: each report label links to its page (HTML) and the URL follows in text; at most 20, then "and N more"', () => {
    const one = t.adminDeskGaveUp(desk(1));
    expect(one.text).toContain(`Report 100: ${N}.podu.dev  unknown (https://dash.podu.dev/admin/reports/100)`);
    expect(one.html).toContain('<a href="https://dash.podu.dev/admin/reports/100" style="color:#55635B;text-decoration:underline;">Report 100</a>');
    const many = t.adminDeskGaveUp(desk(25));
    expect(hrefs(many.html).filter((h) => /\/admin\/reports\/\d+$/.test(h))).toHaveLength(20);
    expect(many.text).toContain('Report 101: http_400 (https://dash.podu.dev/admin/reports/101)');
    expect(many.text).toContain('https://dash.podu.dev/admin/reports/119');
    expect(many.text).not.toContain('https://dash.podu.dev/admin/reports/120');
    expect(many.text).toContain('\nand 5 more\n\n');
    expect(many.text).toContain('Open reports: https://dash.podu.dev/admin/reports\n');
  });

  it('URL-encodes names in links', () => {
    const m = t.reserveReleased('a b&c');
    expect(m.text).toContain('Claim it again: https://dash.podu.dev/claim?name=a%20b%26c');
    expect(t.podReserved('a/b', d).text).toContain('https://dash.podu.dev/pods/a%2Fb');
    expect(t.mxDecision('a/b', true).text).toContain('Open your pod: https://dash.podu.dev/pods/a%2Fb');
  });

  it('the button is bulletproof for Outlook desktop: padded td (mso-padding-alt) and a padded inline-block link, at least 44px tall', () => {
    const m = t.podLive(N);
    const td = /<td bgcolor="#34C46A" style="([^"]*)"><a href="[^"]*" style="([^"]*)"/.exec(m.html);
    expect(td).not.toBeNull();
    const [, tdStyle, aStyle] = td!;
    expect(tdStyle).toContain('border-radius:999px');
    expect(tdStyle).toContain('background-color:#34C46A');
    expect(tdStyle).toContain('mso-padding-alt:12px 24px');
    expect(aStyle).toContain('display:inline-block');
    expect(aStyle).toContain('padding:12px 24px');
    expect(aStyle).toContain('line-height:20px');
    expect(aStyle).toContain('border-radius:999px');
    // 12 + 20 + 12 = 44px of touch target.
    const pad = Number(/padding:(\d+)px/.exec(aStyle)![1]);
    const lh = Number(/line-height:(\d+)px/.exec(aStyle)![1]);
    expect(2 * pad + lh).toBeGreaterThanOrEqual(44);
  });

  it('the button table sits 8px below what comes before it and leaves 5px under it', () => {
    expect(t.podLive(N).html).toMatch(/<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 5px;"><tr><td bgcolor="#34C46A"/);
  });

  it('long unbroken words in body text wrap instead of widening the mail on narrow screens', () => {
    const m = t.adminDeskUnauthorized();
    const styles = [...m.html.matchAll(/<p style="([^"]*font-size:16px[^"]*)"/g)];
    expect(styles.length).toBeGreaterThan(0);
    for (const [, style] of styles) {
      expect(style).toContain('overflow-wrap:break-word');
      expect(style).toContain('word-break:break-word');
    }
  });

  it('the preheader is the heading, hidden', () => {
    expect(t.podLive(N).html).toMatch(/<div style="display:none;[^"]*">Your pod is live<\/div>/);
  });
});

describe('mail layout: renderMail', () => {
  const base: MailLayout = { subject: 's', status: { word: 'Live', tone: 'pea' }, head: { kind: 'none' }, heading: 'h', body: ['b'], why: 'w' };

  it('escapes & < > " and \' everywhere, including the title and preheader', () => {
    const m = renderMail({ ...base, subject: `a & b <c> "d" 'e'`, heading: `<h>`, body: [`x & <y>`], why: `w <z>` });
    expect(m.html).toContain('<title>a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39;</title>');
    expect(m.html).toContain('>&lt;h&gt;</h1>');
    expect(m.html).toContain('>&lt;h&gt;</div>');
    expect(m.html).toContain('>x &amp; &lt;y&gt;</p>');
    expect(m.html).toContain('>w &lt;z&gt;</p>');
    expect(m.text).toContain('x & <y>');
  });

  it('a code head: large mono code, "Status: code X" in text, "Your code is X" preheader; 6 digits shown as two groups of three', () => {
    const m = renderMail({ ...base, status: { word: 'Podu Desk', tone: 'bridge' }, head: { kind: 'code', value: ' 482913 ' } });
    expect(m.text.startsWith('Podu Desk: code 482 913\n\nh\n\n')).toBe(true);
    expect(m.html).toMatch(/font-size:34px;line-height:40px;font-weight:600;letter-spacing:6px;[^"]*">482 913<\/p>/);
    expect(m.html).toMatch(/<div style="display:none;[^"]*">Your code is 482 913<\/div>/);
  });

  it('a code that is not exactly 6 digits is shown unchanged', () => {
    for (const code of ['12345', '1234567', '48291a', '482 913']) {
      const m = renderMail({ ...base, status: { word: 'Podu Desk', tone: 'bridge' }, head: { kind: 'code', value: code } });
      expect(m.text.startsWith(`Podu Desk: code ${code}\n\n`)).toBe(true);
      expect(m.html).toContain(`letter-spacing:6px;overflow-wrap:break-word;word-break:break-word;">${code}</p>`);
      expect(m.html).toContain(`mso-hide:all;">Your code is ${code}</div>`);
    }
  });

  it('no heading: no h1, and the preheader is the first paragraph; small after-lines are muted 14px', () => {
    const m = renderMail({ ...base, heading: '', body: ['First para', 'Second'], after: ['After line'], small: true });
    expect(m.html).not.toContain('<h1');
    expect(m.html).toMatch(/<div style="display:none;[^"]*">First para<\/div>/);
    expect(m.html).toContain('<p style="margin:14px 0 0;color:#55635B;font-family:');
    expect(m.html).toMatch(/font-size:14px;line-height:21px;[^"]*">After line<\/p>/);
    expect(m.text).toBe('First para\n\nSecond\n\nAfter line\n\n--\nw\nSupport: support@podu.dev\nPrivacy: https://www.podu.dev/privacy\nTerms: https://www.podu.dev/terms');
  });

  it('an explicit preheader wins', () => {
    expect(renderMail({ ...base, preheader: 'Pre <x>' }).html).toMatch(/<div style="display:none;[^"]*">Pre &lt;x&gt;<\/div>/);
  });

  it('facts: newlines become <br> (HTML) and ", " (text); mono values use the mono stack; last row has a bottom border', () => {
    const m = renderMail({ ...base, facts: [{ label: 'A', value: 'one' }, { label: 'B', value: 'x\ny', mono: true }] });
    expect(m.text).toContain('\n\nA: one\nB: x, y\n\n');
    expect(m.html).toMatch(/font-family:ui-monospace[^"]*font-size:14px;[^"]*">x<br>y<\/td>/);
    expect((m.html.match(/border-bottom:1px solid #DCE3DC;/g) ?? []).length).toBe(2);
  });
});

describe('mail layout: escaping', () => {
  const SCRIPT = '<script>alert(1)</script>';
  const IMG = '"><img src=x onerror=alert(1)>';
  const hostile = (s: string) => [
    t.podLive(s),
    t.podReserved(s, d, { approved: true, note: s }),
    t.reserveReleased(s),
    t.podTakenDown(s, s, s),
    t.accountBanned(s, s, [s]),
    t.nsDecision(s, false, s),
    t.mxDecision(s, true, s),
    t.nameDecision(s, false, s),
    t.adminNsRequest(s, s, [s], s),
    t.adminMxRequest(s, s, s, [{ priority: 10, host: s }], s),
    t.adminNameRequest(s, s, s),
    t.adminSafeBrowsing(s, s),
    t.adminAiFlag(s, { at: s, verdict: 'suspicious', brand: s, reason: s, url: s }),
    t.adminSharedTxtRefused(s),
    t.adminDeskGaveUp([{ reportId: 1, podName: s, lastError: s }]),
  ];

  it.each([SCRIPT, IMG])('%s appears only escaped in HTML and readable in text', (s) => {
    for (const m of hostile(s)) {
      expect(m.html).not.toContain('<script');
      expect(m.html).not.toContain('<img src=x');
      expect(m.html.match(/<img/g)).toHaveLength(1);
      expect(m.html).toContain(escapeHtml(s));
      expect(m.text).toContain(s.trim());
      // Every href stays on Podu's hosts even with hostile names in the path or query.
      for (const href of hrefs(m.html)) if (!href.startsWith('mailto:')) expect(new URL(href).hostname.endsWith('podu.dev')).toBe(true);
    }
  });

  it('control characters are removed from both versions; newlines in a reason become line breaks', () => {
    const m = t.adminNsRequest('alice', 'octo', ['ns1.example.net'], 'line one\r\nline two\u0007');
    expect(m.text).toContain('Reason: line one\nline two');
    expect(m.html).toContain('line one<br>line two');
    for (const s of [m.text, m.html]) expect(s).not.toMatch(/[\r\u0007]/);
  });

  it('format characters (bidi overrides, zero-width) are removed from subject, html and text; newlines and tabs stay', () => {
    const FMT = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00AD]/;
    const evil = 'gpj.exe\u202Eabc\u200Bdef\u2066x\u2069\uFEFF\u00AD';
    const mails = [
      t.podTakenDown(N, `Phishing\u202E page\nsecond\tline ${evil}`),
      t.podReserved(N, d, { approved: true, note: `Enjoy\u202E ${evil}` }),
      t.accountBanned(`octo\u200B`, `Spam ${evil}`, [N]),
      t.adminNameRequest(`ali\u202Ece`, 'octo', `Reason ${evil}`),
      t.adminSharedTxtRefused(`_vercel\u202E`),
      t.adminMxRequest(N, 'octo', `Mail\u202E Co`, [{ priority: 10, host: 'mx1.example.net' }], evil),
    ];
    for (const m of mails) for (const s of [m.subject, m.text, m.html]) expect(s).not.toMatch(FMT);
    expect(mails[0].text).toContain('Phishing page\nsecond\tline gpj.exeabcdefx');
    expect(mails[1].html).toContain('Enjoy gpj.exeabcdefx');
    expect(mails[3].subject).toBe('Name request for alice.podu.dev');
  });

  it('joiners (ZWNJ U+200C, ZWJ U+200D) stay, so emoji sequences, Bengali and Persian text are unchanged', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const bengali = 'র\u200D্যাব';
    const persian = 'می\u200Cخواهم';
    for (const s of [family, bengali, persian]) {
      const mails = [
        t.podReserved(N, d, { approved: true, note: `Note ${s} end` }),
        t.podTakenDown(N, `Reason ${s} end`),
        t.adminNameRequest('alice', 'octo', `Reason ${s} end`),
      ];
      for (const m of mails) {
        expect(m.text).toContain(` ${s} end`);
        expect(m.html).toContain(` ${s} end`);
      }
    }
    // Bidi controls and other format characters next to a joiner are still removed.
    const m = t.podReserved(N, d, { approved: true, note: `a\u200Db\u200Cc\u202E\u200B\u200E\u200F\u061C\u2066\u2069\uFEFF\u00ADd` });
    expect(m.text).toContain('a\u200Db\u200Ccd');
    expect(m.html).toContain('a\u200Db\u200Ccd');
  });
});
