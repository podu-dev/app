/** The five policies exported for the static site and security:md, checked as data. */
import { describe, expect, it } from 'vitest';
import { CONTACTS, OPERATOR, POLICIES, abuse, acceptableUse, privacy, security, terms, type Policy } from '@/content/policies';
import { plainText } from '@/content/policies/inline';

const CONTACTS_BY_POLICY: [Policy, (keyof typeof CONTACTS)[]][] = [
  [terms, ['legal', 'support', 'abuse', 'privacy', 'security']],
  [privacy, ['privacy', 'support']],
  [acceptableUse, ['abuse']],
  [abuse, ['abuse', 'legal', 'support']],
  [security, ['security']],
];

const blocksText = (blocks: Policy['sections'][number]['blocks']) => blocks.flatMap((b) => (typeof b === 'string' ? [b] : b.list)).join('\n');
const allText = (p: Policy) => [p.title, p.summary, ...p.sections.flatMap((s) => [s.heading, blocksText(s.blocks)])].join('\n');
const section = (p: Policy, id: string) => blocksText(p.sections.find((s) => s.id === id)!.blocks);

describe('policies', () => {
  it('cover all five, in order, with unique section ids', () => {
    expect(POLICIES.map((p) => p.slug)).toEqual(['terms', 'privacy', 'acceptable-use', 'abuse', 'security']);
    for (const p of POLICIES) expect(new Set(p.sections.map((s) => s.id)).size, p.slug).toBe(p.sections.length);
  });

  describe.each(CONTACTS_BY_POLICY)('$slug', (policy, contacts) => {
    it('links the right contacts as mailto links', () => {
      for (const c of contacts) expect(allText(policy), c).toContain(`(mailto:${CONTACTS[c]})`);
    });

    it('has no placeholders, personal names, IP addresses or street addresses other than the operator office', () => {
      const text = allText(policy).split(OPERATOR.address).join('');
      expect(text).not.toMatch(/\b(TODO|TBD|XXX|lorem)\b|\[(name|your name|operator|address|company)\]|\{\{/i);
      expect(text).not.toMatch(new RegExp(['rg', 'regenera'].join('-'), 'i'));
      expect(text).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
      expect(text).not.toMatch(/\b(road|street|avenue|house no|floor)\b/i);
      expect(text).not.toMatch(/\b(guarantee|guaranteed)\b/i);
    });
  });

  it('privacy names Google reCAPTCHA with Google’s Privacy Policy and Terms, and the retention periods', () => {
    const cookies = section(privacy, 'cookies');
    expect(cookies).toContain('Google reCAPTCHA');
    expect(cookies).toContain('(https://policies.google.com/privacy)');
    expect(cookies).toContain('(https://policies.google.com/terms)');
    const retention = plainText(section(privacy, 'retention'));
    for (const s of ['Audit log, including what our scans did: 30 days', 'rate limits: 48 hours', '30 days after the report is closed', '30 days after the decision', '12 months after your last sign-in', 'the last 14 nightly copies']) {
      expect(retention).toContain(s);
    }
  });

  it('privacy and terms publish the operator office address (GDPR Art. 13(1)(a))', () => {
    for (const p of [privacy, terms]) expect(plainText(allText(p)), p.slug).toContain(OPERATOR.address);
  });

  it('terms name the operator, the age, account age and pod limits, and Bangladeshi law', () => {
    const t = plainText(allText(terms));
    for (const s of ['Instructorium', 'Dhaka, Bangladesh', 'at least 13', 'at least 30 days old', 'up to 15 pods', '10 pod changes per hour', 'laws of Bangladesh', 'courts of Dhaka', 'at least 14 days']) {
      expect(t).toContain(s);
    }
  });

  it('abuse policy says "aim to" for the 24-hour target and covers appeals within 30 days', () => {
    const t = plainText(allText(abuse));
    expect(t).toContain('We aim to act on clear phishing and malware within 24 hours.');
    expect(t).toMatch(/within 30 days/);
  });
});
