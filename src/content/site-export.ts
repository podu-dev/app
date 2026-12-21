import { createHash } from 'node:crypto';
import { CHECKER } from '@/content/site/home/checker-copy';
import { HOME } from '@/content/site/home/copy';
import { HOSTS } from '@/content/site/home/hosts';
import { FAQ, FAQ_PAGE, FAQ_TOPICS, faqJsonLd } from '@/content/site/faq/questions';
import { GUIDE_PAGE, GUIDES_INDEX, setupTitle, STILL_STUCK } from '@/content/site/guides/copy';
import { GUIDE_GROUPS, GUIDES, recordBlock, recordTypes, type GuideRecord } from '@/content/site/guides/hosts';
import { HTTPS_GUIDE } from '@/content/site/guides/https/content';
import { OLD_GUIDE_HASHES } from '@/content/site/guides/old-hashes';
import { parseGuideText, plainGuideText, type RichPart } from '@/content/site/guides/rich-text';
import { LOOKUP_PAGE, LOOKUP_RESULT } from '@/content/site/lookup/copy';
import { LOOKUP_MAX_INPUT } from '@/content/site/lookup/lookup-name';
import { RULES_PAGE } from '@/content/site/rules/content';
import { LIMIT_ROWS, REQUEST_CHECKLISTS, REQUEST_REVIEW } from '@/content/site/rules/limits';
import { STATUS_LABELS } from '@/components/status-labels';
import { CHROME_LABELS, CLAIM_LINK, FOOTER_DESCRIPTION, FOOTER_GITHUB, FOOTER_GROUPS, FOOTER_LINKS, FOOTER_NOTE, NAV_LINKS, SIGN_IN_LINK } from '@/content/site/nav-links';
import { EARLY_ACCESS_NOTE, LAUNCH_DATE_TEXT } from '@/lib/launch';
import { LIMITS } from '@/lib/pods/constants';
import { OG_IMAGE, SITE_DESCRIPTION, SITE_NAME, SITE_SHARE_DESCRIPTION, SITE_TITLE, SITE_TWITTER_DESCRIPTION, SITE_URL } from '@/lib/seo';
import { APP_REPO_URL, CC_BY_URL, CONTACTS, OPERATOR, POLICIES, POLICIES_UPDATED, type Policy, type PolicyBlock } from './policies';
import { NOT_FOUND } from './not-found';
import { formatDate, licenceNote, parseInline } from './policies/inline';
import { OFFICIAL_NAMES, OFFICIAL_NAMES_TEXT } from './policies/official-names';
import { ABUSE_REPORT, POLICY_PAGES } from './policies/pages';
import { SECURITY_TXT, SECURITY_TXT_EXPIRES } from './policies/security-txt';

/**
 * Builds the files `npm run site:content` writes for the static website: the same public texts the app's pages
 * render, as data. The file shapes are documented in scripts/site-content.mts. Pure and deterministic: no clock, no
 * environment, keys sorted, so the same code always gives byte-identical files.
 */

/** Bump when a file's shape changes in a way a reader of the old shape would misread. */
export const SITE_CONTENT_SCHEMA_VERSION = 1;

export const MANIFEST_FILE = 'manifest.json';

/** Policy markup ([text](url) only) as parts. */
const policyParts = (source: string): RichPart[] => parseInline(source);
/** Guide markup (`code`, alice.podu.dev, [text](/path)) as parts. */
const guideParts = (source: string): RichPart[] => parseGuideText(source);

function policyBlock(block: PolicyBlock) {
  return typeof block === 'string'
    ? { type: 'paragraph' as const, parts: policyParts(block) }
    : { type: 'list' as const, items: block.list.map(policyParts) };
}

function policyEntry(p: Policy) {
  return {
    slug: p.slug,
    path: `/${p.slug}`,
    title: p.title,
    page: POLICY_PAGES[p.slug],
    updated: p.updated,
    updatedText: formatDate(p.updated),
    summary: policyParts(p.summary),
    sections: p.sections.map((s) => ({ id: s.id, heading: s.heading, blocks: s.blocks.map(policyBlock) })),
    licence: policyParts(licenceNote(p.slug)),
  };
}

const records = (list: readonly GuideRecord[]) => ({ records: list, recordBlock: recordBlock(list) });

function guidesFile() {
  const H = HTTPS_GUIDE;
  return {
    index: {
      path: '/guides',
      title: GUIDES_INDEX.title,
      description: GUIDES_INDEX.description,
      lead: GUIDES_INDEX.lead,
      callout: guideParts(GUIDES_INDEX.callout),
      troubleTitle: GUIDES_INDEX.troubleTitle,
      trouble: GUIDES_INDEX.trouble.map(guideParts),
      stillStuck: STILL_STUCK,
    },
    page: {
      allGuides: GUIDE_PAGE.allGuides,
      inPodu: GUIDE_PAGE.inPodu,
      httpsTitle: GUIDE_PAGE.httpsTitle,
      moreHttps: guideParts(GUIDE_PAGE.moreHttps),
      troubleTitle: GUIDE_PAGE.troubleTitle,
      stillStuck: STILL_STUCK,
      claim: { text: GUIDE_PAGE.claim, href: CLAIM_LINK.href },
      onThisPage: GUIDE_PAGE.onThisPage,
      pager: GUIDE_PAGE.pager,
      copy: GUIDE_PAGE.copy,
    },
    groups: GUIDE_GROUPS,
    oldHashes: OLD_GUIDE_HASHES,
    guides: GUIDES.map((g) => ({
      slug: g.slug,
      path: `/guides/${g.slug}`,
      label: g.label,
      group: g.group,
      title: g.title,
      description: plainGuideText(g.summary),
      summary: guideParts(g.summary),
      recordTypes: recordTypes(g),
      intro: guideParts(g.intro),
      setupTitle: setupTitle(g),
      setup: g.setup.map(guideParts),
      podu: g.podu.map(guideParts),
      ...records(g.records),
      https: guideParts(g.https),
      troubleshooting: g.troubleshooting.map(guideParts),
    })),
    https: {
      path: '/guides/https',
      title: H.title,
      description: H.description,
      intro: guideParts(H.intro),
      hostsTitle: H.hostsTitle,
      hostsIntro: guideParts(H.hostsIntro),
      hosts: H.hosts.map((h) => ({ label: h.label, guide: h.guide, text: guideParts(h.text) })),
      hostsOutro: guideParts(H.hostsOutro),
      ownServer: {
        title: H.ownServer.title,
        intro: guideParts(H.ownServer.intro),
        steps: H.ownServer.steps.map((s) => ({ title: s.title, body: s.body.map(guideParts), ...(s.records ? records(s.records) : {}) })),
      },
      keysTitle: H.keysTitle,
      keys: H.keys,
      troubleshooting: H.troubleshooting.map(guideParts),
    },
  };
}

function rulesFile() {
  const { lead, ...rest } = RULES_PAGE;
  return {
    ...rest,
    path: '/rules',
    lead: guideParts(lead),
    limits: LIMIT_ROWS.map((r) => ({ what: r.what, limit: policyParts(r.limit) })),
    requestReview: REQUEST_REVIEW,
    checklists: REQUEST_CHECKLISTS.map((c) => ({
      id: c.id,
      title: c.title,
      accepted: c.accepted.map(policyParts),
      refused: c.refused.map(policyParts),
      after: policyParts(c.after),
    })),
    officialNames: { names: OFFICIAL_NAMES, text: policyParts(OFFICIAL_NAMES_TEXT) },
    // A summary may link (the abuse one links the report form).
    policySummaries: rest.policySummaries.map((p) => ({ ...p, text: policyParts(p.text) })),
  };
}

function homeFile() {
  return {
    path: '/',
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    ...HOME,
    how: { ...HOME.how, steps: HOME.how.steps.map((s) => ({ ...s, body: guideParts(s.body) })) },
    hosts: { ...HOME.hosts, items: HOSTS },
    deal: { ...HOME.deal, items: HOME.deal.items.map((d) => ({ term: d.term, desc: guideParts(d.desc) })) },
    questions: { ...HOME.questions, items: HOME.questions.items.map((q) => ({ q: q.q, a: guideParts(q.a) })) },
  };
}

function faqFile() {
  return {
    path: '/faq',
    ...FAQ_PAGE,
    lead: policyParts(FAQ_PAGE.lead),
    topics: FAQ_TOPICS,
    items: FAQ.map((f) => ({ id: f.id, topic: f.topic, q: f.q, a: f.a.map(policyParts) })),
    jsonLd: faqJsonLd(),
  };
}

function siteFile() {
  return {
    name: SITE_NAME,
    origin: SITE_URL,
    locale: 'en_GB',
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    shareDescription: SITE_SHARE_DESCRIPTION,
    twitterDescription: SITE_TWITTER_DESCRIPTION,
    ogImage: OG_IMAGE,
    operator: OPERATOR,
    contacts: CONTACTS,
    urls: { appRepo: APP_REPO_URL, ccBy: CC_BY_URL, githubOrg: FOOTER_GITHUB.href },
    policiesUpdated: POLICIES_UPDATED,
    launchDate: LAUNCH_DATE_TEXT,
    earlyAccessNote: EARLY_ACCESS_NOTE,
    limits: LIMITS,
    officialNames: OFFICIAL_NAMES,
    securityTxtExpires: SECURITY_TXT_EXPIRES,
    nav: NAV_LINKS,
    claim: CLAIM_LINK,
    signIn: SIGN_IN_LINK,
    chrome: CHROME_LABELS,
    footer: { links: FOOTER_LINKS, github: FOOTER_GITHUB, note: FOOTER_NOTE, description: FOOTER_DESCRIPTION, groups: FOOTER_GROUPS },
    notFound: NOT_FOUND,
  };
}

/** Recursively sorts object keys (arrays keep their order), so the JSON text never depends on insertion order. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/** Pretty JSON with sorted keys and a trailing newline. */
export const stableJson = (value: unknown): string => `${JSON.stringify(sortKeys(value), null, 2)}\n`;

/** Every file `npm run site:content` writes (name → content), the manifest last. */
export function buildSiteContent(): Map<string, string> {
  const files = new Map<string, string>([
    ['checker.json', stableJson(CHECKER)],
    ['faq.json', stableJson(faqFile())],
    ['guides.json', stableJson(guidesFile())],
    ['home.json', stableJson(homeFile())],
    ['lookup.json', stableJson({ path: '/lookup', ...LOOKUP_PAGE, maxInput: LOOKUP_MAX_INPUT, result: LOOKUP_RESULT, statusLabels: STATUS_LABELS })],
    ['policies.json', stableJson({ updated: POLICIES_UPDATED, tocTitle: RULES_PAGE.tocTitle, updatedLabel: 'Last updated', policies: POLICIES.map(policyEntry), abuseReport: ABUSE_REPORT })],
    ['rules.json', stableJson(rulesFile())],
    ['security.txt', SECURITY_TXT],
    ['site.json', stableJson(siteFile())],
  ]);
  const manifest = {
    schemaVersion: SITE_CONTENT_SCHEMA_VERSION,
    generator: 'npm run site:content (podu-dev/app)',
    files: [...files].map(([name, content]) => ({
      name,
      bytes: Buffer.byteLength(content),
      sha256: createHash('sha256').update(content).digest('hex'),
    })),
  };
  files.set(MANIFEST_FILE, stableJson(manifest));
  return files;
}
