/** The home page copy exported for the static site (src/content/site/home), checked as data. Was tests/ui/home-page. */
import { describe, expect, it } from 'vitest';
import { HOME } from '@/content/site/home/copy';
import { HOSTS } from '@/content/site/home/hosts';
import { guideBySlug } from '@/content/site/guides/hosts';
import { DANGLING_DAYS } from '@/lib/cron/scan';
import { INACTIVE_DAYS, WARNING_DAYS } from '@/lib/cron/inactive';
import { OWN_PROVIDERS } from '../helpers/own-providers';

const answer = (q: string) => HOME.questions.items.find((i) => i.q === q)?.a ?? '';

describe('home copy', () => {
  it('lists the 6 hosts, each with its own guide', () => {
    expect(HOSTS).toHaveLength(6);
    for (const h of HOSTS) expect(guideBySlug(h.guide)?.label, h.guide).toBeTruthy();
  });

  it('the Vercel card names no fixed CNAME value (each project has its own)', () => {
    const vercel = HOSTS.find((h) => h.name === 'Vercel')!;
    expect(vercel.example).toBe('value Vercel shows');
    expect(JSON.stringify(vercel)).not.toContain('cname.vercel-dns.com');
  });

  it('says up to 15 pods, never 3', () => {
    expect(answer('How many pods can I have?')).toBe('Up to 15 per person, 2 during early access.');
    expect(JSON.stringify(HOME)).not.toMatch(/\b3 pods\b|up to 3\b/i);
  });

  it('FAQ: the stop-using answer matches the scan lifecycle the cron enforces', () => {
    const a = answer('What if I stop using my pod?');
    expect(a).toContain(`point at nothing for ${DANGLING_DAYS} days are released`);
    expect(a).toContain(`doesn’t answer for ${INACTIVE_DAYS} days`);
    expect(a).toContain(`${WARNING_DAYS} days later`);
  });

  it('FAQ: email (MX) is on request from My Pods, checked by a person, on a pod using A records', () => {
    const a = answer('Can I use it for email?');
    expect(a).not.toMatch(/not yet/i);
    for (const t of ['on request', 'email (MX) records from My Pods', 'A person checks each request', 'A records']) expect(a).toContain(t);
    expect(a).not.toMatch(/add a mail \(MX\) record/i);
  });

  it('FAQ: during early access the email answer says requests start on launch day', () => {
    expect(answer('Can I use it for email?')).toMatch(/^Yes, on request, from 9 February 2027\. /);
  });

  it('six questions, linking to all questions on /faq', () => {
    expect(HOME.questions.items).toHaveLength(6);
    expect(HOME.questions.more).toEqual({ text: 'All questions', href: '/faq' });
  });

  it('never names the providers Podu itself runs on', () => {
    expect(JSON.stringify({ HOME, HOSTS })).not.toMatch(OWN_PROVIDERS);
  });
});
