/** The FAQ exported for the static site (src/content/site/faq/questions.ts), checked as data. Was tests/ui/faq. */
import { describe, expect, it } from 'vitest';
import { FAQ, FAQ_PAGE, FAQ_TOPICS, faqJsonLd } from '@/content/site/faq/questions';
import { GUIDES } from '@/content/site/guides/hosts';
import { plainText } from '@/content/policies/inline';
import { LIMITS } from '@/lib/pods/constants';
import { MAX_MX_RECORDS, NS_MAX, NS_MIN } from '@/lib/pods/validate';
import { MAX_AT_TXT, MAX_DKIM, MAX_TXT_NAMES } from '@/lib/pods/records';
import { SHARED_TXT_TTL_DAYS } from '@/lib/pods/shared-presets';
import { OWN_PROVIDERS } from '../helpers/own-providers';

const answer = (id: string) => plainText(FAQ.find((f) => f.id === id)!.a.join(' '));
/** Every link target on the FAQ page: [text](href) markup and href fields. */
const hrefs = () => {
  const text = JSON.stringify({ FAQ, FAQ_PAGE, FAQ_TOPICS });
  return [...[...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]), ...[...text.matchAll(/"href":"([^"]+)"/g)].map((m) => m[1])];
};

describe('FAQ content', () => {
  it('ids are unique', () => {
    expect(new Set(FAQ.map((f) => f.id)).size).toBe(FAQ.length);
  });

  it('asks about 15 questions, including the ones support hears most', () => {
    expect(FAQ.length).toBeGreaterThanOrEqual(14);
    const qs = FAQ.map((f) => f.q).join('\n');
    for (const q of [
      'Why doesn’t my CNAME work?',
      'Why can’t I add email (MX) to a pod that uses a CNAME?',
      'How do I get email on my pod?',
      'How long until my pod works?',
      'Do I get HTTPS?',
      'Does Podu give me an SSL certificate?',
      'Can I move my pod to another host?',
      'How do I delete a pod?',
      'Can I give my pod to someone else?',
      'Why was my name refused?',
      'Can I use my own nameservers?',
      'How do I report a pod?',
      'Is it really free?',
      'How many pods can I have?',
      'Why do I have to sign in with GitHub or GitLab?',
      'What about my pod is public?',
    ]) expect(qs).toContain(q);
  });

  it('answers match the code and the policies', () => {
    expect(answer('email')).toContain('a person checks each request');
    expect(answer('email')).toContain(`up to ${MAX_MX_RECORDS} mail servers`);
    expect(answer('email')).toContain('A records');
    expect(answer('mx-cname')).toContain('a name with a CNAME can’t have any other record');
    expect(answer('nameservers')).toContain(`${NS_MIN} to ${NS_MAX} nameservers`);
    expect(answer('nameservers')).toContain('a person checks each request');
    expect(answer('how-many')).toContain(`Up to ${LIMITS.podsPerUser} per person`);
    expect(answer('how-many')).toContain(`at least ${LIMITS.minAccountAgeDays} days old`);
    expect(answer('how-many')).toContain('whether you sign in with GitHub, GitLab or both');
    expect(answer('github')).toContain('both sign-ins lead to the same Podu account');
    expect(answer('github')).toContain('An email address that isn’t verified is never used to join accounts.');
    expect(answer('change-host')).toContain(`up to ${LIMITS.changesPerHour} pod changes per hour`);
    // updatePod keeps TXT and approved MX (resolveEditMx); MX can't stay next to a CNAME (MX_SWITCH).
    expect(answer('change-host')).toContain('its TXT records and approved email records stay');
    expect(answer('change-host')).toContain('A pod with email (MX) records or TXT values on the pod name can’t move to a CNAME host, so remove them first.');
    expect(answer('change-host')).not.toContain('The old records are replaced');
    expect(answer('email')).toContain('unless the pod is taken down or being deleted');
    expect(answer('report')).toContain('Apart from a few technical names that Podu keeps for its own email and services and for domain checks (like _psl, and _vercel, where users publish their own host checks)');
    expect(answer('report')).not.toMatch(/runs only/);
    // Terms: "You may not sell, rent or transfer it."
    expect(answer('transfer')).toMatch(/^No\. Pods can’t be transferred, sold or rented/);
    expect(answer('free')).toContain('no paid tiers, no ads, no tracking and no analytics');
    expect(answer('https')).toContain('Enforce HTTPS');
    expect(answer('https')).toContain('.dev names only work over HTTPS');
  });

  it('early access: the email and nameserver answers say when their requests open', () => {
    expect(answer('email')).toContain('Email requests open on 9 February 2027.');
    expect(answer('nameservers')).toContain('Nameserver requests open on 9 February 2027.');
  });

  it('HTTPS and certificates: the host or your own server issues it; Podu never holds keys', () => {
    expect(FAQ.find((f) => f.id === 'ssl')?.q).toBe('Does Podu give me an SSL certificate?');
    const ssl = answer('ssl');
    expect(ssl).toMatch(/^No\./);
    expect(ssl).toContain('never issues, stores or sees certificates or private keys');
    expect(FAQ.find((f) => f.id === 'ssl')!.a.join(' ')).toContain('](/guides/https)');
    const https = answer('https');
    expect(https).toContain('certbot');
    expect(https).toContain('_acme-challenge');
    expect(FAQ.find((f) => f.id === 'https')!.a.join(' ')).toContain('](/guides/https)');
    for (const id of ['ssl', 'https']) expect(answer(id), id).not.toMatch(/wildcard|public suffix/i);
    // Pods can't be transferred.
    expect(answer('transfer')).toMatch(/^No\. Pods can’t be transferred, sold or rented/);
  });

  it('states the request rule and the TXT, email authentication and host verification behaviour', () => {
    for (const id of ['email', 'nameservers']) {
      expect(answer(id), id).toContain('approved unless the pod name is tied to a well-known brand or trademark');
      expect(answer(id), id).toMatch(/Approved (email|nameservers) stays? while you keep the pod, unless the pod is taken down/);
    }
    expect(answer('email')).toContain(`SPF, DMARC and up to ${MAX_DKIM} DKIM keys`);
    expect(answer('email')).toContain('Removing email also removes SPF, DMARC, DKIM and those mail names.');
    expect(answer('email')).toContain('Mail names like _mta-sts go in as a Custom TXT record.');
    const txt = answer('txt');
    expect(FAQ.find((f) => f.id === 'txt')?.q).toBe('Can I add TXT records to verify my pod?');
    expect(txt).toContain(`up to ${MAX_TXT_NAMES} names that start with an underscore`);
    expect(txt).toContain('pick Custom TXT record and type the name too: @ for the pod name, or a name that starts with an underscore, like _myservice.');
    expect(txt).toContain('Names Podu uses, like _vercel, can’t be added.');
    expect(txt).toContain(`up to ${MAX_AT_TXT} TXT values on the pod name itself`);
    expect(txt).toContain('own server (A records)');
    expect(txt).toContain('_vercel.podu.dev');
    expect(txt).toContain('Host verification in My Pods');
    expect(txt).toContain(`removed after ${SHARED_TXT_TTL_DAYS} days`);
    expect(txt).toContain('No other sub-names and no wildcards');
    // Nothing tells a user to write to support for a normal verification.
    expect(txt).not.toContain('support@');
  });

  it('links the guides and the rules, and every guide link exists', () => {
    const all = hrefs();
    for (const h of ['/guides', '/guides/https', '/rules', '/rules#requests', '/rules#limits', '/guides/improvmx', '/guides/nameservers', 'https://dash.podu.dev/report', '/lookup']) {
      expect(all).toContain(h);
    }
    const slugs = new Set<string>([...GUIDES.map((g) => g.slug), 'https']);
    for (const h of all.filter((x) => x.startsWith('/guides/'))) expect(slugs.has(h.slice('/guides/'.length).split('#')[0]), h).toBe(true);
  });

  it('FAQPage structured data with plain-text answers', () => {
    const ld = faqJsonLd() as { '@context': string; '@type': string; mainEntity: { '@type': string; name: string; acceptedAnswer: { '@type': string; text: string } }[] };
    expect(ld['@context']).toBe('https://schema.org');
    expect(ld['@type']).toBe('FAQPage');
    expect(ld.mainEntity).toHaveLength(FAQ.length);
    for (const [i, q] of ld.mainEntity.entries()) {
      expect(q['@type']).toBe('Question');
      expect(q.name).toBe(FAQ[i].q);
      expect(q.acceptedAnswer['@type']).toBe('Answer');
      expect(q.acceptedAnswer.text.length).toBeGreaterThan(20);
      expect(q.acceptedAnswer.text).not.toMatch(/\]\(|<[a-z]/i);
    }
  });

  it('names none of Podu’s own providers and no IP address', () => {
    const text = JSON.stringify(FAQ);
    expect(text).not.toMatch(OWN_PROVIDERS);
    expect(text).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
  });
});
