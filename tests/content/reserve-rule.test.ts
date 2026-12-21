/**
 * Public texts: the 14-day pointing rule, TXT records by preset, abuse reports through the form or
 * abuse@ (never a public issue), Turnstile and the support desk in Privacy, and absolute links to dashboard pages.
 */
import { describe, expect, it } from 'vitest';
import { POLICIES, privacy, terms } from '@/content/policies';
import { DASH_ORIGIN, REPORT_URL } from '@/content/policies/contacts';
import { plainText } from '@/content/policies/inline';
import { toMarkdown } from '@/content/policies/markdown';
import { ABUSE_REPORT } from '@/content/policies/pages';
import { POINT_RULE, REMINDER_TEXT } from '@/content/policies/reserve';
import { buildSiteContent } from '@/content/site-export';
import { FAQ } from '@/content/site/faq/questions';
import { GUIDES, type Guide } from '@/content/site/guides/hosts';
import { GUIDES_INDEX, STILL_STUCK } from '@/content/site/guides/copy';
import { parseGuideText } from '@/content/site/guides/rich-text';
import { CHECKER } from '@/content/site/home/checker-copy';
import { HOME } from '@/content/site/home/copy';
import { LOOKUP_RESULT } from '@/content/site/lookup/copy';
import { RULES_PAGE } from '@/content/site/rules/content';
import { LIMIT_ROWS, REQUEST_CHECKLISTS } from '@/content/site/rules/limits';
import { REMINDER_DAYS } from '@/lib/cron/reserve';
import { RESERVE_DAYS } from '@/lib/pods/constants';
import { DKIM_SELECTORS, TXT_PRESETS, presetForRecord } from '@/lib/pods/txt-presets';

const blocks = (p: (typeof POLICIES)[number], id: string) =>
  plainText(p.sections.find((s) => s.id === id)!.blocks.flatMap((b) => (typeof b === 'string' ? [b] : b.list)).join('\n'));
const answer = (id: string) => plainText(FAQ.find((f) => f.id === id)!.a.join(' '));
const guideText = (g: Guide) => [g.summary, g.intro, ...g.setup, ...g.podu, g.https, ...g.troubleshooting].join('\n');
const site = buildSiteContent();
const exported = [...site.values()].join('\n');
const policiesMd = POLICIES.map(toMarkdown).join('\n');

describe('the 14-day pointing rule', () => {
  it('the shared sentences use the constants the cron uses', () => {
    expect(POINT_RULE).toBe(`Point it within ${RESERVE_DAYS} days or it’s released.`);
    expect(REMINDER_DAYS).toEqual([7, 1]);
    expect(REMINDER_TEXT).toBe('We email you when 7 days are left and again when 1 day is left.');
  });

  it('terms state it as a rule, in the summary, the limits and the automatic decisions', () => {
    expect(plainText(terms.summary)).toContain(`A pod you claim is yours at once, but if you don’t point it within ${RESERVE_DAYS} days it is released.`);
    const limits = blocks(terms, 'limits');
    expect(limits).toContain(`Claiming takes only the name, and the pod is yours at once. Point it within ${RESERVE_DAYS} days or it is released`);
    expect(limits).toContain(REMINDER_TEXT);
    expect(limits).toContain('Once a pod is released, anyone can claim the name.');
    expect(blocks(terms, 'automated-decisions')).toContain(`we release a pod that is not pointed within ${RESERVE_DAYS} days of the claim`);
  });

  it('privacy lists the pointing clock among the automatic decisions', () => {
    expect(blocks(privacy, 'automated-decisions')).toContain(`releases a new pod that is not pointed within ${RESERVE_DAYS} days of the claim`);
  });

  it('rules, the FAQ, home, the checker, lookup and the guides say it too', () => {
    expect(LIMIT_ROWS.find((r) => r.what === 'Time to point a new pod')?.limit).toBe(
      `${RESERVE_DAYS} days from the claim. A pod not pointed by then is released, and anyone can claim the name.`,
    );
    expect(RULES_PAGE.policySummaries.find((p) => p.id === 'terms')!.text).toContain(`point it within ${RESERVE_DAYS} days or it’s released`);
    const claim = answer('claim');
    expect(claim).toContain('Claiming takes only the name. The pod is yours at once');
    expect(claim).toContain(POINT_RULE);
    expect(claim).toContain(REMINDER_TEXT);
    expect(claim).toContain('anyone can claim the name');
    expect(HOME.how.steps[1].body).toContain(POINT_RULE);
    expect(HOME.questions.items.find((q) => q.q === 'What if I stop using my pod?')!.a).toContain(`isn’t pointed within ${RESERVE_DAYS} days is released`);
    expect(CHECKER.free.sub).toContain(POINT_RULE);
    expect(LOOKUP_RESULT.reserved).toContain(`within ${RESERVE_DAYS} days of the claim, it is released`);
    expect(GUIDES_INDEX.lead).toContain(POINT_RULE);
  });

  it('nothing still says a claim asks for the host', () => {
    expect(exported).not.toMatch(/on the claim page and (paste|use|enter)|Pick [A-Z][\w. ]+ on the claim page/);
    expect(exported).not.toContain('Tell us where it should point');
    expect(exported).not.toContain('pick your host, and it');
    // Guide intros: the host's value is used when pointing, not when claiming.
    expect(exported).not.toMatch(/claim your pod with it|before claiming/);
  });
});

describe('TXT records by preset', () => {
  it('every guide that adds a preset TXT record tells the user to pick that preset by its title', () => {
    for (const g of GUIDES) {
      for (const r of g.records.filter((x) => x.type === 'TXT')) {
        const p = presetForRecord(r.name, r.value, 'alice');
        expect(p, `${g.slug} ${r.name}`).not.toBeNull();
        if (!p || TXT_PRESETS.find((x) => x.id === p.preset)!.group === 'email') continue;
        expect(guideText(g), `${g.slug} ${r.name}`).toContain(`pick ${TXT_PRESETS.find((x) => x.id === p.preset)!.title}`);
      }
    }
  });

  it('preset texts never ask the user to type a TXT name; only Custom TXT record takes a typed name', () => {
    for (const t of [exported, policiesMd]) {
      expect(t).not.toMatch(/Enter only the first part of the name|For the name, paste|choose Add TXT record|Add TXT on the pod name/);
      expect(t).not.toMatch(/like _atproto or _acme-challenge/);
    }
    expect(answer('txt')).toContain('Podu sets the name, and you paste the value.');
    expect(answer('txt')).toContain('If your service isn’t in the list, pick Custom TXT record and type the name too');
  });

  it('GitHub organisation verification goes through a Custom TXT record with the name GitHub shows', () => {
    const org = GUIDES.find((g) => g.slug === 'github-org-domain')!;
    expect(org.records).toEqual([{ name: '_github-challenge-yourorg', type: 'TXT', value: 'abc123example' }]);
    expect(presetForRecord('_github-challenge-yourorg', 'abc123example', 'alice')).toEqual({ preset: 'custom', name: '_github-challenge-yourorg' });
    const text = guideText(org);
    expect(text).toContain('pick Custom TXT record');
    expect(text).toContain('Verified and approved domains');
    expect(text).toContain('type only the first part of the name GitHub shows');
    expect(text).toContain('Continue verifying, then Verify');
    expect(text).not.toContain('isn’t available');
    expect(text).toContain('[GitHub Pages guide](/guides/github-pages)');
  });

  it('the DKIM selectors named in the FAQ are exactly the ones the API accepts, and SES uses BYODKIM', () => {
    expect(DKIM_SELECTORS).toContain('zoho');
    const email = answer('email');
    expect(email).toContain(`A DKIM selector comes from a fixed list: ${DKIM_SELECTORS.slice(0, -1).join(', ')} and ${DKIM_SELECTORS.at(-1)}.`);
    expect(email).toContain('Easy DKIM');
    expect(email).toContain('BYODKIM');
    expect(REQUEST_CHECKLISTS.find((c) => c.id === 'mx')!.after).toContain('Easy DKIM isn’t supported');
    const zoho = guideText(GUIDES.find((g) => g.slug === 'zoho-mail')!);
    for (const m of zoho.matchAll(/pick `([a-z0-9]+)` as the selector/g)) expect(DKIM_SELECTORS as readonly string[]).toContain(m[1]);
  });

  it('DNS-01 works through the acme preset, and the FAQ and own-server guide say so', () => {
    const acme = TXT_PRESETS.find((p) => p.id === 'acme')!;
    expect(acme.name({ login: 'alice' })).toBe('_acme-challenge');
    expect(answer('https')).toContain(`pick ${acme.title} and paste the value your ACME client shows`);
    expect(answer('txt')).toContain('_acme-challenge for a certificate');
    expect(guideText(GUIDES.find((g) => g.slug === 'own-server')!)).toContain('Get the certificate through DNS instead');
    expect(exported).not.toMatch(/doesn’t work on a pod|enter `_acme-challenge`/);
  });
});

describe('abuse reports: the form or abuse@, never a public issue', () => {
  it('no exported text or policy Markdown points to a GitHub issue', () => {
    for (const t of [exported, policiesMd]) {
      expect(t).not.toMatch(/public issue|open an issue|issues\/new|abuse-report\.yml|\/issues\b/i);
    }
  });

  it('the report box offers the form and abuse@, with a link to how reports are handled', () => {
    expect(ABUSE_REPORT.email.address).toBe('abuse@podu.dev');
    expect(ABUSE_REPORT.email.link).toEqual({ text: 'what happens after you report', href: 'https://www.podu.dev/abuse#what-happens' });
    expect(STILL_STUCK).toEqual({ before: 'Still stuck? Write to', link: { text: 'support@podu.dev', href: 'mailto:support@podu.dev' }, after: '.' });
  });
});

describe('privacy: Turnstile, the support desk and reserved pods', () => {
  it('discloses Cloudflare Turnstile on www and keeps reCAPTCHA for the claim and report forms', () => {
    expect(plainText(privacy.summary)).toContain('Google reCAPTCHA on the claim and report forms, and Cloudflare Turnstile on the name check and Look up at www.podu.dev');
    const sharing = blocks(privacy, 'sharing');
    expect(sharing).toContain('Cloudflare: Turnstile, an invisible bot check on the name check and Look up at www.podu.dev.');
    expect(sharing).toContain('Cloudflare receives your IP address and browser signals');
    expect(sharing).toContain('Google: reCAPTCHA (bot checks on the claim and report forms)');
    const cookies = blocks(privacy, 'cookies');
    expect(cookies).toContain('Cloudflare Turnstile runs only when you use the name check or Look up on www.podu.dev');
    expect(privacy.sections.find((s) => s.id === 'cookies')!.blocks.flatMap((b) => (typeof b === 'string' ? [b] : b.list)).join('\n')).toContain(
      '(https://www.cloudflare.com/turnstile-privacy-policy/)',
    );
    // No claim the policy can't back: nothing says Turnstile sets no cookies.
    expect(cookies).not.toMatch(/Turnstile (does not|doesn’t) set/);
  });

  it('says reports go to the support desk, the email is used to reply, and the desk copy follows the same retention', () => {
    expect(blocks(privacy, 'sharing')).toContain('Our own support desk, which runs on a hosting provider, receives each abuse report');
    expect(blocks(privacy, 'sharing')).toContain('we use it to reply to you');
    expect(blocks(privacy, 'retention')).toContain(
      'Abuse reports: 30 days after the report is closed. A report that led to a takedown is kept while the pod stays taken down. The copy in our support desk follows the same rule.',
    );
  });

  it('says a pod that is not pointed yet shows as reserved in Look up', () => {
    expect(blocks(privacy, 'public')).toContain('A pod you have claimed but not pointed yet shows as reserved in Look up');
  });
});

describe('links to the dashboard are absolute (www renders them)', () => {
  const DASH_PATHS = /^\/(claim|pods|report|account|requests|admin|signin)\b/;

  it('no exported href or link part is a bare dashboard path', () => {
    const hrefs = [...exported.matchAll(/"href": "([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThan(20);
    for (const h of hrefs) expect(h, h).not.toMatch(DASH_PATHS);
    expect(exported).not.toMatch(/\]\(\/(claim|pods|report|account|requests|admin|signin)\b/);
    expect(policiesMd).not.toContain('www.podu.dev/report');
    expect(policiesMd).toContain(`(${REPORT_URL})`);
  });

  it('guide markup turns a full dashboard URL into a link, and any other site stays text', () => {
    expect(parseGuideText(`See [My Pods](${DASH_ORIGIN}/pods).`)).toContainEqual({ kind: 'link', text: 'My Pods', href: 'https://dash.podu.dev/pods' });
    for (const bad of ['[x](https://dash.podu.dev.evil.com/pods)', '[x](https://evil.com/pods)', '[x](http://dash.podu.dev/pods)', '[x](https://dash.podu.devx/)']) {
      expect(parseGuideText(bad).some((p) => p.kind === 'link'), bad).toBe(false);
    }
  });

  it('account deletion points to Account and data, not My Pods', () => {
    expect(answer('delete-account')).toContain('Then open Account and data, choose Delete my account');
    expect(FAQ.find((f) => f.id === 'delete-account')!.a[0]).toContain(`(${DASH_ORIGIN}/account)`);
    for (const t of [exported, policiesMd]) expect(t).not.toMatch(/bottom of My Pods|account (yourself )?in My Pods/);
  });
});
