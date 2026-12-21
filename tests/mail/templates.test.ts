import { describe, it, expect } from 'vitest';
import * as t from '@/lib/mail/templates';

const FOOTER = '\n\n--\n';
const LINKS = '\nSupport: support@podu.dev\nPrivacy: https://www.podu.dev/privacy\nTerms: https://www.podu.dev/terms';
const d = new Date('2026-11-18T12:00:00Z');

const cases: [string, { subject: string; text: string }, string[]][] = [
  ['podLive', t.podLive('alice'), ['alice.podu.dev']],
  ['podNotReaching', t.podNotReaching('alice', d), ['alice.podu.dev', '18 November 2026']],
  ['inactiveWarning', t.inactiveWarning('alice', d), ['alice.podu.dev', '18 November 2026']],
  ['podReleased dangling', t.podReleased('alice', 'dangling'), ['alice.podu.dev', '14 days']],
  ['podReleased inactive', t.podReleased('alice', 'inactive'), ['alice.podu.dev', '90 days']],
  ['podTakenDown', t.podTakenDown('alice', 'Phishing', 'abuse@podu.dev'), ['alice.podu.dev', 'Phishing', 'abuse@podu.dev']],
  ['adminNsRequest', t.adminNsRequest('alice', 'octo', ['ns1.example.net', 'ns2.example.net'], 'I run my own DNS'), ['alice.podu.dev', '@octo', 'ns1.example.net', 'ns2.example.net', 'I run my own DNS']],
  ['nsDecision approved', t.nsDecision('alice', true), ['alice.podu.dev', 'Approved']],
  ['nsDecision rejected', t.nsDecision('alice', false, 'Nameservers did not resolve'), ['alice.podu.dev', 'Nameservers did not resolve']],
  ['adminNameRequest', t.adminNameRequest('mail', 'octo', 'My project is called mail'), ['mail.podu.dev', '@octo', 'My project is called mail']],
  ['nameDecision approved', t.nameDecision('mail', true, 'Enjoy'), ['mail.podu.dev', 'Enjoy']],
  ['nameDecision rejected', t.nameDecision('mail', false), ['mail.podu.dev']],
  ['adminSafeBrowsing', t.adminSafeBrowsing('alice', 'bad.example.com'), ['alice.podu.dev', 'bad.example.com']],
  ['adminAiFlag', t.adminAiFlag('alice', { at: '2026-11-18T12:00:00.000Z', verdict: 'suspicious', brand: 'Example Bank', reason: 'Looks like a bank login.', url: 'https://alice.podu.dev/' }), ['alice.podu.dev', 'Suspicious', 'Example Bank', 'Looks like a bank login.', 'Nothing was changed. Review the pod and take it down if needed.', '/admin/pods/alice']],
  ['adminSyncCap', t.adminSyncCap(42), ['42']],
  ['accountBanned', t.accountBanned('octo', 'Repeated phishing', ['alice', 'bob']), ['@octo', 'Repeated phishing', 'alice.podu.dev', 'bob.podu.dev', 'abuse@podu.dev']],
  ['podReserved', t.podReserved('alice', d), ['alice.podu.dev', 'Point by: 18 November 2026', 'Counts: CNAME or A record', '/pods/alice']],
  ['podReserved approved', t.podReserved('alice', d, { approved: true, note: 'Enjoy' }), ['alice.podu.dev', 'approved', 'Note from Podu: Enjoy', '18 November 2026']],
  ['reserveReminder 7', t.reserveReminder('alice', 7, d), ['alice.podu.dev', '7 days', '18 November 2026', '/pods/alice']],
  ['reserveReminder 1', t.reserveReminder('alice', 1, d), ['alice.podu.dev', '1 day', '18 November 2026', '/pods/alice']],
  ['reserveReleased', t.reserveReleased('alice'), ['alice.podu.dev', '14 days', 'Anyone can claim the name now', '/claim']],
];

describe('mail templates', () => {
  it.each(cases)('%s: subject, footer, plain text, pod address', (_name, m, expected) => {
    expect(m.subject.trim()).not.toBe('');
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.text).toContain(FOOTER);
    expect(m.text.endsWith(LINKS)).toBe(true);
    expect(m.text).not.toMatch(/<\/?[a-z][^>]*>/i);
    for (const s of expected) expect(m.text).toContain(s);
  });

  it('a released mail says the name is free again', () => {
    expect(t.podReleased('alice', 'inactive').text).toContain('Its records are gone and the name is free again.');
    expect(t.podReleased('alice', 'dangling').text).toContain('so we removed its records. The name is free again.');
  });

  it('a released mail with DNS removal still pending does not say the records are gone or removed', () => {
    for (const cause of ['dangling', 'inactive'] as const) {
      const m = t.podReleased('alice', cause, { pending: true });
      expect(m.text).not.toContain('records are gone');
      expect(m.text).not.toContain('we removed');
      expect(m.text).toContain("We're removing its records now, and the name will be free in a few minutes.");
    }
    expect(t.podReleased('alice', 'dangling', { pending: true }).text).toContain('can be taken over, so we released it.');
  });

  it('nsDecision and nameDecision differ for approve and reject', () => {
    expect(t.nsDecision('a', true).subject).not.toBe(t.nsDecision('a', false).subject);
    expect(t.nameDecision('a', true).subject).not.toBe(t.nameDecision('a', false).subject);
  });

  it('accountBanned states the ban, the reason, the appeal route, and reads well with no pods', () => {
    const m = t.accountBanned('octo', 'Spam', []);
    expect(m.subject).toBe('Your Podu account has been banned');
    expect(m.text).toContain("We banned your Podu account\n\nIt can't claim or change pods any more.");
    expect(m.text).toContain('Reason: Spam');
    expect(m.text).toContain('within 30 days');
    expect(m.text).not.toContain('Pods taken down');
  });

  it('podTakenDown defaults the appeal address to abuse@podu.dev', () => {
    expect(t.podTakenDown('alice', 'Malware').text).toContain('To appeal, write to abuse@podu.dev within 30 days');
    expect(t.podTakenDown('alice', 'Malware', 'legal@podu.dev').text).toContain('To appeal, write to legal@podu.dev within 30 days');
  });

  it('strips control characters other than newlines from supplied text', () => {
    const m = t.adminNsRequest('alice', 'octo', ['ns1.example.net'], 'line one\r\nline two\u0007');
    expect(m.text).toContain('line one\nline two');
    expect(m.text).not.toMatch(/[\r\u0007]/);
  });

  it('podNotReaching: released after 14 days without DNS answers, otherwise warned first', () => {
    const text = t.podNotReaching('alice', d).text;
    expect(text).toContain('If the target stops answering in DNS for 14 days, we release the name so nobody else can take it over. In any other case we warn you first.');
    expect(text).toContain('Failing since: 18 November 2026');
  });

  it('podTakenDown tells the owner the 30-day appeal window from the abuse policy', () => {
    const text = t.podTakenDown('alice', 'Phishing').text;
    expect(text).toContain('within 30 days');
    expect(text).not.toMatch(/reply to abuse@/);
  });

  it('reserved-pod mails: subjects, the pointing deadline, and what a release means', () => {
    expect(t.podReserved('alice', d).subject).toBe('alice.podu.dev is yours');
    expect(t.podReserved('alice', d).text).toContain('Point your pod by 18 November');
    expect(t.podReserved('alice', d).text).toContain("Add a CNAME or A record for your host. If the pod isn't pointed by then, the name is released and anyone can claim it.");
    expect(t.reserveReminder('alice', 7, d).subject).toBe('7 days left to point alice.podu.dev');
    expect(t.reserveReminder('alice', 1, d).subject).toBe('1 day left to point alice.podu.dev');
    expect(t.reserveReminder('alice', 1, d).text).not.toContain('1 days');
    // A TXT record alone does not stop the clock.
    expect(t.reserveReminder('alice', 7, d).text).toContain(
      "Add a CNAME or A record by 18 November 2026, or the name is released. A TXT record on its own doesn't count.",
    );
    const rel = t.reserveReleased('alice');
    expect(rel.subject).toBe('alice.podu.dev has been released');
    expect(rel.text).toContain("It wasn't pointed within 14 days. Anyone can claim the name now, you included.");
  });

  // With the DNS removal still pending the name is not free yet, so the mail never says it can be claimed now.
  it('a released reserved pod with DNS removal pending says it will be free once the records are removed', () => {
    const pending = t.reserveReleased('alice', { pending: true }).text;
    expect(pending).not.toMatch(/claim the name now/i);
    expect(pending).toContain("It wasn't pointed within 14 days. We're removing its records now. In a few minutes anyone can claim the name, you included.");
    expect(pending).toContain('Claim it again: http://localhost:3000/claim?name=alice');
    const done = t.reserveReleased('alice').text;
    expect(done).not.toContain('removing its records');
  });
});
