import { describe, expect, it } from 'vitest';
import { FAQ, FAQ_TOPICS, faqJsonLd } from '@/content/site/faq/questions';
import { GUIDES } from '@/content/site/guides/hosts';
import { HOSTS } from '@/content/site/home/hosts';
import { CLAIM_LINK, FOOTER_GITHUB, FOOTER_LINKS, NAV_LINKS } from '@/content/site/nav-links';
import { CONTACTS, POLICIES, acceptableUse, terms } from '@/content/policies';
import { HTTPS_GUIDE } from '@/content/site/guides/https/content';
import { buildSiteContent } from '@/content/site-export';
import { classifyName } from '@/lib/pods/policy';

/** The words the www redesign reads (new fields only; the older fields are covered in site-content.test.ts). */
const files = buildSiteContent();
const json = <T,>(name: string) => JSON.parse(files.get(name) ?? 'null') as T;

type Link = { text: string; href: string };
type Checker = {
  hint: string;
  checking: string;
  unreachable: { title: string; text: string; retry: string };
  free: { after: string; action: string; href: string; sub: string; claim: string; record: { label: string; type: string; value: string } };
  taken: { strong: string; href: string; hint: string; lookup: string };
  request: { action: string; href: string; title: string; text: string };
  reserved: { title: string; why: Link };
  invalid: { short: { title: string; text: string }; hyphen: { title: string; text: string } };
};

describe('checker.json: the redesign states', () => {
  const c = json<Checker>('checker.json');

  it('has the checking, unreachable, free, taken, request and reserved words', () => {
    expect(c.checking).toBe('Checking {name}.podu.dev…');
    expect(c.unreachable).toEqual({
      title: "The name check didn’t answer.",
      text: 'Nothing is wrong with the name. Try again in a moment.',
      retry: 'Try again',
    });
    expect(c.free).toMatchObject({
      sub: 'Sign in with GitHub or GitLab and it’s yours at once. Point it within 14 days or it’s released.',
      href: 'https://dash.podu.dev/claim?name=',
      claim: 'Claim {name}.podu.dev',
      record: { label: "The record we’ll create", type: 'CNAME', value: 'the address your host gives you' },
    });
    expect(c.taken).toMatchObject({ hint: 'Try a variation, like {name}-dev or {name}app.', lookup: 'See who owns it', href: '/lookup?name=' });
    expect(c.request).toMatchObject({
      title: 'This name is available on request.',
      text: "Tell us what it’s for. A person reads every request, and we email you the decision.",
      href: 'https://dash.podu.dev/claim?name=',
    });
    expect(c.reserved).toEqual({ title: "This name can’t be claimed.", why: { text: 'Why names are refused', href: '/faq#refused' } });
    // The reserved link points at a real FAQ answer.
    expect(FAQ.some((f) => f.id === 'refused')).toBe(true);
  });

  it('has invalid titles for exactly the two shapes the name check calls invalid', () => {
    expect(c.invalid.short).toEqual({
      title: 'One character is too short.',
      text: 'Pod names need at least two characters. Most two-character names are available on request.',
    });
    expect(c.invalid.hyphen).toEqual({ title: "Names can’t start or end with a hyphen.", text: 'Move the hyphen inside the name, like my-app.' });
    for (const name of ['a', '7', '-ab', 'ab-', '-']) expect(classifyName(name).kind, name).toBe('invalid');
    // Two characters are a request, never invalid, so the short text is true.
    expect(classifyName('qz').kind).toBe('request');
  });

  it('uses only the {name} placeholder, in the strings that show the name', () => {
    const text = files.get('checker.json') ?? '';
    expect(text.match(/\{[a-z]+\}/g)?.every((t) => t === '{name}')).toBe(true);
    expect(text).not.toMatch(/→|usually within/);
  });
});

describe('home.json: the host chips row', () => {
  it('has the row label and the all-guides link, and the six hosts are real guides', () => {
    const home = json<{ hosts: { chips: { label: string; all: Link }; items: { guide: string }[] } }>('home.json');
    expect(home.hosts.chips).toEqual({ label: 'Guides for', all: { text: 'All guides', href: '/guides' } });
    expect(home.hosts.items.map((h) => h.guide)).toEqual(HOSTS.map((h) => h.guide));
    const slugs = new Set(GUIDES.map((g) => g.slug));
    for (const h of HOSTS) expect(slugs.has(h.guide), h.guide).toBe(true);
  });
});

describe('lookup.json: the redesign words', () => {
  it('has the records title, copy labels, the free state and the taken-down link', () => {
    type Result = { records: string; history: string; copy: { idle: string; done: string; failed: string }; free: { href: string; empty: string; claim: string }; takenDownLink: Link };
    const { result } = json<{ result: Result }>('lookup.json');
    expect(result.records).toBe('Records');
    expect(result.history).toBe('History');
    expect(result.copy).toEqual({ idle: 'Copy', done: 'Copied', failed: "Couldn't copy. The value is selected, so you can copy it yourself." });
    expect(result.free).toMatchObject({ empty: "{name}.podu.dev isn't anyone's pod yet, so there is nothing to show.", claim: 'Claim {name}.podu.dev', href: 'https://dash.podu.dev/claim?name=' });
    expect(result.takenDownLink).toEqual({ text: 'Read the Acceptable Use Policy', href: '/acceptable-use' });
  });
});

describe('guides.json: guide page words', () => {
  it('has the table of contents, pager and copy labels, and keeps the trouble title', () => {
    const { page } = json<{ page: Record<string, unknown> }>('guides.json');
    expect(page).toMatchObject({
      onThisPage: 'On this page',
      pager: { label: 'More guides', previous: 'Previous', next: 'Next' },
      copy: { idle: 'Copy value', done: 'Copied', failed: "Couldn’t copy. The value is selected, so you can copy it yourself." },
      troubleTitle: "It doesn’t work?",
    });
  });
});

describe('faq.json: topics, search and answer links', () => {
  type Faq = {
    topics: { id: string; title: string }[];
    allTopics: string;
    topicsLabel: string;
    items: { id: string; topic: string }[];
    search: { label: string; placeholder: string };
    noMatch: { before: string; link: Link; after: string };
    linkToAnswer: string;
    jsonLd: unknown;
  };
  const faq = json<Faq>('faq.json');

  it('has the six topics in order', () => {
    expect(faq.topics.map((t) => t.title)).toEqual([
      'Getting started',
      'Records and hosts',
      'Email',
      'HTTPS',
      'Your pods and account',
      'Safety and what’s public',
    ]);
    expect(faq.topics).toEqual(FAQ_TOPICS);
    expect(new Set(faq.topics.map((t) => t.id)).size).toBe(faq.topics.length);
  });

  it('puts every question in a topic, as the design groups them, and every topic has questions', () => {
    const byTopic = Object.fromEntries(faq.topics.map((t) => [t.title, faq.items.filter((i) => i.topic === t.id).map((i) => i.id)]));
    expect(byTopic).toEqual({
      'Getting started': ['claim', 'how-long', 'refused', 'free', 'how-many', 'early-access', 'github'],
      'Records and hosts': ['cname', 'txt', 'change-host', 'nameservers'],
      Email: ['mx-cname', 'email'],
      HTTPS: ['https', 'ssl'],
      'Your pods and account': ['delete', 'delete-account', 'transfer'],
      'Safety and what’s public': ['report', 'public'],
    });
    expect(faq.items.map((i) => i.id)).toEqual(FAQ.map((f) => f.id));
  });

  it('has the search, no-match and answer-link words; the structured data is unchanged', () => {
    expect(faq.search).toEqual({ label: 'Search questions', placeholder: 'Search questions' });
    expect(faq.allTopics).toBe('All questions');
    expect(faq.topicsLabel).toBe('Topics');
    expect(faq.noMatch).toEqual({
      before: 'No question matches “{query}”. Try a shorter word, or write to',
      link: { text: CONTACTS.support, href: `mailto:${CONTACTS.support}` },
      after: '.',
    });
    expect(faq.linkToAnswer).toBe('Link to this answer');
    expect(faq.jsonLd).toEqual(faqJsonLd());
    expect(JSON.stringify(faq.jsonLd)).not.toContain('topic');
  });
});

describe('site.json: footer groups and the 404 words', () => {
  type Site = {
    footer: { description: string; groups: { title: string; links: { href: string; label: string }[] }[]; links: unknown; note: string };
    notFound: { title: string; heading: string; text: string; lookup: Link; home: Link };
  };
  const site = json<Site>('site.json');

  it('groups the footer links in three columns and keeps the old fields', () => {
    expect(site.footer.description).toBe('Your pod on the internet.');
    expect(site.footer.groups).toEqual([
      {
        title: 'Product',
        links: [
          { href: '/#how', label: 'How it works' },
          { href: '/guides', label: 'Host guides' },
          { href: '/lookup', label: 'Look up a pod' },
          { href: '/faq', label: 'FAQ' },
        ],
      },
      {
        title: 'Rules and policies',
        links: [
          { href: '/rules', label: 'Rules' },
          { href: '/acceptable-use', label: 'Acceptable use' },
          { href: '/terms', label: 'Terms' },
          { href: '/privacy', label: 'Privacy' },
          { href: '/security', label: 'Security' },
          { href: '/abuse', label: 'Report abuse' },
        ],
      },
    ]);
    expect(site.footer.links).toEqual(FOOTER_LINKS);
    // Every old footer and header link (except My Pods and the claim button, which live in the header) is in a group.
    const grouped = new Set(site.footer.groups.flatMap((g) => g.links.map((l) => l.href)));
    // GitHub is in the bottom line instead, so no group repeats it.
    for (const l of [...FOOTER_LINKS, ...NAV_LINKS]) if (l.label !== 'My Pods') expect(grouped.has(l.href), l.href).toBe(true);
    expect(grouped.has(FOOTER_GITHUB.href)).toBe(false);
    expect(grouped.has(CLAIM_LINK.href)).toBe(false);
  });

  it('has the 404 words', () => {
    expect(site.notFound).toEqual({
      title: 'Page not found',
      heading: 'This page could not be found.',
      text: 'Check the address, or look up a pod by its name.',
      lookup: { text: 'Look up a pod', href: '/lookup' },
      home: { text: 'Podu home', href: '/' },
    });
  });
});

describe('policies.json: the table of contents label', () => {
  it('has "On this page"', () => {
    expect(json<{ tocTitle: string }>('policies.json').tocTitle).toBe('On this page');
  });
});

describe('every exported file', () => {
  it('has no arrows and no unconfirmed review times', () => {
    for (const [name, text] of files) expect(text, name).not.toMatch(/→|usually within a few days/);
  });
});

describe('guide setup titles', () => {
  it('reads naturally for every guide, with no capital letter mid-sentence', async () => {
    const { setupTitle } = await import('@/content/site/guides/copy');
    expect(setupTitle({ group: 'hosting', label: 'Your own server' } as never)).toBe('On your own server first');
    expect(setupTitle({ group: 'hosting', label: 'Vercel' } as never)).toBe('At Vercel first');
    expect(setupTitle({ group: 'advanced', label: 'Nameservers' } as never)).toBe('At your DNS provider');
  });
});

describe('site chrome labels', () => {
  it('exports the landmark, skip link and menu labels', () => {
    const site = json<{ chrome: unknown }>('site.json');
    expect(site.chrome).toEqual({
      skipLink: 'Skip to content', home: 'Podu home', mainNav: 'Main', footerNav: 'Footer',
      menu: 'Menu', breadcrumb: 'Breadcrumb', launchNotice: 'Launch notice',
    });
  });
});

describe('policies.json: the last-updated label', () => {
  it('has the words shown before each policy date', () => {
    expect(json<{ updatedLabel: string }>('policies.json').updatedLabel).toBe('Last updated');
  });
});

describe('lookup.json: the no-JavaScript note', () => {
  it('says JavaScript is needed, with no link to GitHub', () => {
    const lookup = json<{ noScript: string }>('lookup.json');
    expect(lookup.noScript).toBe('Looking up a pod needs JavaScript. Turn it on and load this page again.');
  });
});

describe('round-one fixes from the public preview', () => {
  it('lookup has its own words for a lookup that did not answer', () => {
    const lookup = json<{ result: { unreachable: unknown } }>('lookup.json');
    expect(lookup.result.unreachable).toEqual({
      title: "The lookup didn't answer.", text: 'Nothing is wrong with the name. Try again in a moment.', retry: 'Try again',
    });
  });
  it('guides list record types in one order, and none for a guide that adds no record', () => {
    const guides = json<{ guides: { slug: string; recordTypes: string[] }[] }>('guides.json').guides;
    const order = ['A', 'CNAME', 'MX', 'TXT', 'NS'];
    for (const g of guides) {
      const idx = g.recordTypes.map((t) => order.indexOf(t));
      expect(idx, g.slug).toEqual([...idx].sort((a, b) => a - b));
    }
    expect(guides.find((g) => g.slug === 'google-search-console')?.recordTypes).toEqual([]);
  });
});

describe('final www audit: copy fixes', () => {
  it('policy prose uses curly double quotes, never straight ones', () => {
    for (const p of POLICIES) {
      const texts = [p.summary, ...p.sections.flatMap((s) => [s.heading, ...s.blocks.flatMap((b) => (typeof b === 'string' ? [b] : b.list))])];
      for (const t of texts) expect(t, p.slug).not.toContain('"');
    }
    const prose = (p: (typeof POLICIES)[number]) => p.sections.flatMap((s) => s.blocks.flatMap((b) => (typeof b === 'string' ? [b] : b.list))).join(' ');
    expect(prose(terms)).toContain('(“we”, “us”)');
    expect(prose(terms)).toContain('provided “as is” and “as available”');
    expect(prose(acceptableUse)).toContain('as a “demo” or for a “security test”');
  });
  it('guide sentences start with a capital and do not repeat their heading or title', () => {
    expect(HTTPS_GUIDE.ownServer.steps[0].body[0]).toBe(
      'Open port 80. Certbot puts a file on your web server, Let’s Encrypt fetches it, and the certificate is issued.',
    );
    const guide = (slug: string) => GUIDES.find((g) => g.slug === slug)!;
    expect(guide('zoho-mail').podu[0]).toMatch(/^Verify first\. Open the pod in My Pods/);
    const org = guide('github-org-domain');
    expect(org.intro).not.toContain(org.title);
    expect(org.intro).toMatch(/^GitHub verifies a domain for an organisation with a TXT record\./);
    expect(org.intro).toContain('In Podu you add it as a Custom TXT record.');
    expect(guide('nameservers').setup[0]).toBe('Add alice.podu.dev as a zone. The provider shows you 2 or more nameservers.');
  });
});

describe('the Sign in link and the Look up help line', () => {
  it('site.json has the header Sign in link to the dashboard', () => {
    expect(json<{ signIn: Link }>('site.json').signIn).toEqual({ label: 'Sign in', href: 'https://dash.podu.dev/signin' });
  });
  it('lookup.json has the help line under the field, with no link', () => {
    type Help = { before: string; example: string; after: string };
    const { help } = json<{ help: Help }>('lookup.json');
    expect(help).toEqual({ before: 'Type a name like', example: 'alice', after: ' to see who owns it and where it points.' });
    expect(`${help.before} ${help.example}${help.after}`).toBe('Type a name like alice to see who owns it and where it points.');
  });
});
