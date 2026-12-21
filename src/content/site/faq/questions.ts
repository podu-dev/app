import { CONTACTS, DASH_ORIGIN, REPORT_URL } from '@/content/policies';
import { POINT_RULE, REMINDER_TEXT } from '@/content/policies/reserve';
import { plainText } from '@/content/policies/inline';
import { LAUNCH_DATE_TEXT } from '@/lib/launch';
import { LIMITS, NAME_MAX_LENGTH, NAME_MAX_REPEAT } from '@/lib/pods/constants';
import { DKIM_SELECTORS } from '@/lib/pods/txt-presets';
import { MAX_MX_RECORDS, NS_MAX, NS_MIN } from '@/lib/pods/validate';
import { MAX_AT_TXT, MAX_DKIM, MAX_TXT_NAMES } from '@/lib/pods/records';
import { SHARED_TXT_TTL_DAYS } from '@/lib/pods/shared-presets';
import { USER_IDLE_MONTHS } from '@/lib/retention';
import { SITE_URL } from '@/lib/seo';

/**
 * The questions on /faq. Each answer is one or more paragraphs in the policy markup ([text](url) is a link), so the
 * page renders links and the structured data gets the same answer as plain text. Numbers come from the constants
 * the code enforces.
 */
export type FaqItem = { id: string; topic: FaqTopicId; q: string; a: readonly string[] };

/** The topics the questions are grouped under, in page order. Every question names one (`topic`). */
export const FAQ_TOPICS = [
  { id: 'start', title: 'Getting started' },
  { id: 'records', title: 'Records and hosts' },
  { id: 'email', title: 'Email' },
  { id: 'https', title: 'HTTPS' },
  { id: 'account', title: 'Your pods and account' },
  { id: 'safety', title: 'Safety and what’s public' },
] as const;
export type FaqTopicId = (typeof FAQ_TOPICS)[number]['id'];

/** The words around the questions. `lead` uses the policy markup; `more` is a sentence with one mail link. */
export const FAQ_PAGE = {
  title: 'Questions and answers',
  description:
    'Answers to common questions about podu.dev pods: CNAME problems, email (MX), HTTPS, how long changes take, nameservers, deleting a pod or your account, limits and what is public.',
  lead: 'The questions people ask most. For step-by-step setup, see the [host guides](/guides); for limits and what is allowed, see the [rules](/rules).',
  more: { before: 'Still stuck? Write to', link: { text: CONTACTS.support, href: `mailto:${CONTACTS.support}` }, after: '.' },
  /** The redesign's words: the topic filter, the search field, the no-match line (`{query}` is what was typed) and the answer link. */
  topicsLabel: 'Topics',
  allTopics: 'All questions',
  search: { label: 'Search questions', placeholder: 'Search questions' },
  noMatch: {
    before: 'No question matches “{query}”. Try a shorter word, or write to',
    link: { text: CONTACTS.support, href: `mailto:${CONTACTS.support}` },
    after: '.',
  },
  linkToAnswer: 'Link to this answer',
} as const;

const support = `[${CONTACTS.support}](mailto:${CONTACTS.support})`;
const abuse = `[${CONTACTS.abuse}](mailto:${CONTACTS.abuse})`;
const privacy = `[${CONTACTS.privacy}](mailto:${CONTACTS.privacy})`;
/** The DKIM selectors a pod can use, as words: `a, b and c`. */
const selectors = `${DKIM_SELECTORS.slice(0, -1).join(', ')} and ${DKIM_SELECTORS[DKIM_SELECTORS.length - 1]}`;

export const FAQ: readonly FaqItem[] = [
  {
    id: 'cname',
    topic: 'records',
    q: 'Why doesn’t my CNAME work?',
    a: [
      'Check three things. First, the target is only the host name your host shows, like alice.github.io: no https:// and no path. Second, your host knows about your pod: add alice.podu.dev as a custom domain there, or it answers with its own error page. Third, a pod points at one host name or at IP addresses, never both, because a CNAME is the only record on its name.',
      'Each [host guide](/guides) has a short “it doesn’t work” checklist, and [Look up a pod](/lookup) shows the records your pod has.',
    ],
  },
  {
    id: 'mx-cname',
    topic: 'email',
    q: 'Why can’t I add email (MX) to a pod that uses a CNAME?',
    a: [
      'DNS doesn’t allow it: a name with a CNAME can’t have any other record, MX included. Email records sit only next to A records. Point the pod at your own server’s IPv4 address first (see [Your own server](/guides/own-server)), then ask for email.',
    ],
  },
  {
    id: 'email',
    topic: 'email',
    q: 'How do I get email on my pod?',
    a: [
      `Email (MX) is on request, and a person checks each request. Your pod must point at your own server with A records. Open the pod in My Pods and, under Email, choose Request email (MX). Enter up to ${MAX_MX_RECORDS} mail servers with their priorities, name your email provider and add a short note on what the mail is for. We email you the decision. Email requests open on ${LAUNCH_DATE_TEXT}.`,
      'Requests are approved unless the pod name is tied to a well-known brand or trademark. Approved email stays while you keep the pod, unless the pod is taken down under the [Acceptable Use Policy](/acceptable-use).',
      `With approved email you can add SPF, DMARC and up to ${MAX_DKIM} DKIM keys in My Pods. A DKIM selector comes from a fixed list: ${selectors}. Mail names like _mta-sts go in as a Custom TXT record. You can remove the MX records yourself at any time, without approval, unless the pod is taken down or being deleted. Removing email also removes SPF, DMARC, DKIM and those mail names. See the [ImprovMX guide](/guides/improvmx) and [what we accept](/rules#requests).`,
      'Amazon SES only sends mail, but it still needs approved email first. Its Easy DKIM picks random selectors, which Podu can’t add, so use BYODKIM (bring your own DKIM key) with a selector from the list.',
    ],
  },
  {
    id: 'claim',
    topic: 'start',
    q: 'What happens when I claim a name?',
    a: [
      `Claiming takes only the name. The pod is yours at once, and nobody else can claim it. Then open it in My Pods and, under Point it, choose CNAME or A and paste the address your host gives you. ${POINT_RULE}`,
      `${REMINDER_TEXT} Once a pod is released, anyone can claim the name.`,
    ],
  },
  {
    id: 'how-long',
    topic: 'start',
    q: 'How long until my pod works?',
    a: [
      'Podu creates the records about a minute after you point your pod. A new name usually works everywhere within a few minutes. After you change a target, the old answer can stay for a while, because DNS resolvers and browsers keep answers for a time. If the old site still shows, try a private window or another network.',
      'Your host then needs to see the record and issue a certificate, which usually takes a few more minutes.',
    ],
  },
  {
    id: 'https',
    topic: 'https',
    q: 'Do I get HTTPS?',
    a: [
      `Yes. Your host issues the certificate once it sees your pod’s record. On GitHub Pages, tick Enforce HTTPS in the Pages settings once the certificate is ready. On your own server you get one yourself, for example from Let’s Encrypt with certbot. If port 80 is closed, use the DNS challenge: under Verification, pick Let’s Encrypt DNS-01 (_acme-challenge) and paste the value your ACME client shows.`,
      '.dev names only work over HTTPS: browsers never open a plain http:// address on .dev, so a site without a certificate won’t load. See [HTTPS for your pod](/guides/https).',
    ],
  },
  {
    id: 'ssl',
    topic: 'https',
    q: 'Does Podu give me an SSL certificate?',
    a: [
      'No. Podu only publishes your pod’s DNS records. The certificate comes from your host, which issues it on its own, or from your own server, for example with Let’s Encrypt. Podu never issues, stores or sees certificates or private keys, so your key stays with you or your host.',
      'See [HTTPS for your pod](/guides/https) for each host and for your own server.',
    ],
  },
  {
    id: 'txt',
    topic: 'records',
    q: 'Can I add TXT records to verify my pod?',
    a: [
      `Yes. Open the pod in My Pods and, under Verification, choose Add a verification record. Pick what the record is for, like a Bluesky handle or Railway. Podu sets the name, and you paste the value. If your service isn’t in the list, pick Custom TXT record and type the name too: @ for the pod name, or a name that starts with an underscore, like _myservice. A pod can have up to ${MAX_TXT_NAMES} names that start with an underscore, like _acme-challenge for a certificate. If your pod points at your own server (A records), you can also add up to ${MAX_AT_TXT} TXT values on the pod name itself. A pod with a CNAME can’t, because a CNAME is the only record on its name. Names Podu uses, like _vercel, can’t be added. No other sub-names and no wildcards.`,
      `Vercel checks its TXT record at _vercel.podu.dev. Paste the value Vercel shows under Host verification in My Pods. It must name your pod, it is public in DNS and in Look up, and it is removed after ${SHARED_TXT_TTL_DAYS} days. Vercel needs it only while it checks.`,
      'SPF, DMARC, DKIM and mail names like _mta-sts come with approved email: see [how to get email on your pod](#email).',
    ],
  },
  {
    id: 'change-host',
    topic: 'records',
    q: 'Can I move my pod to another host?',
    a: [
      `Yes. Open the pod in My Pods and, under Point it, choose Change where it points. Paste the new host’s address, switching between CNAME and A if you need to. This replaces the pod’s target records; its TXT records and approved email records stay. A pod with email (MX) records or TXT values on the pod name can’t move to a CNAME host, so remove them first. Add your pod as a custom domain at the new host too. You can make up to ${LIMITS.changesPerHour} pod changes per hour.`,
    ],
  },
  {
    id: 'delete',
    topic: 'account',
    q: 'How do I delete a pod?',
    a: [
      'Open the pod in My Pods and, under Danger zone, choose Release and type the pod’s name to confirm. Its DNS records are removed and the name is free for anyone to claim. A pod that was taken down can’t be deleted by its owner while it is suspended.',
    ],
  },
  {
    id: 'delete-account',
    topic: 'account',
    q: 'How do I delete my account?',
    a: [
      `Delete your pods first. Then open [Account and data](${DASH_ORIGIN}/account), choose Delete my account and type your username. Your account and any open requests are deleted at once.`,
      `A pod that was taken down can’t be deleted by its owner, and a banned account can’t be deleted this way. In those cases, or if you prefer, write to ${privacy}. If you simply stop using Podu, an account with no pods and no open requests is deleted ${USER_IDLE_MONTHS} months after your last sign-in.`,
    ],
  },
  {
    id: 'transfer',
    topic: 'account',
    q: 'Can I give my pod to someone else?',
    a: [
      'No. Pods can’t be transferred, sold or rented: see the [Terms](/terms#limits). If someone else should run the project, delete the pod and they can claim the name with their own account. Names are first come, first served, so someone else could claim it in between.',
    ],
  },
  {
    id: 'refused',
    topic: 'start',
    q: 'Why was my name refused?',
    a: [
      `Names are checked automatically. A name is refused when it is longer than ${NAME_MAX_LENGTH} characters, has one character ${NAME_MAX_REPEAT} or more times in a row, is kept for the platform or for technical use (like www, mail or ns), looks like a brand or a login page, is offensive, or uses punycode tricks. Two-letter names and some generic words are available on request: the claim page then offers Ask for this name.`,
      `If you think a refusal is wrong, write to ${support}.`,
    ],
  },
  {
    id: 'nameservers',
    topic: 'records',
    q: 'Can I use my own nameservers?',
    a: [
      `Yes, on request, and a person checks each request. Claim the pod first, then open it in My Pods and, under Nameservers, choose Request own nameservers. Paste ${NS_MIN} to ${NS_MAX} nameservers and add a short note on what you will run. Once approved, they replace all other records on the pod. Nameserver requests open on ${LAUNCH_DATE_TEXT}.`,
      'Requests are approved unless the pod name is tied to a well-known brand or trademark. Approved nameservers stay while you keep the pod, unless the pod is taken down under the [Acceptable Use Policy](/acceptable-use).',
      'See the [own nameservers guide](/guides/nameservers) and [what we accept](/rules#requests).',
    ],
  },
  {
    id: 'report',
    topic: 'safety',
    q: 'How do I report a pod?',
    a: [
      `Use the [report form](${REPORT_URL}) or write to ${abuse}. You don’t need an account, and your report stays private. A person reviews every report, and we aim to act on clear phishing and malware within 24 hours.`,
      'The only websites Podu runs are www.podu.dev, dash.podu.dev (where you sign in and manage your pods) and podu.dev. Apart from a few technical names that Podu keeps for its own email and services and for domain checks (like _psl, and _vercel, where users publish their own host checks), every other name is a user’s pod: see [official podu.dev names](/rules#official-names).',
    ],
  },
  {
    id: 'free',
    topic: 'start',
    q: 'Is it really free?',
    a: [
      'Yes. There are no paid tiers, no ads, no tracking and no analytics, and we never sell data. The code is open source under the MIT licence.',
    ],
  },
  {
    id: 'how-many',
    topic: 'start',
    q: 'How many pods can I have?',
    a: [
      `Up to ${LIMITS.podsPerUser} per person by default, whether you sign in with GitHub, GitLab or both. During early access, until ${LAUNCH_DATE_TEXT}, the default is ${LIMITS.earlyAccessPods}. We can set a personal limit for an account. The account you sign in with must be at least ${LIMITS.minAccountAgeDays} days old. All the limits are on the [Rules](/rules#limits) page.`,
    ],
  },
  {
    id: 'early-access',
    topic: 'start',
    q: 'What does early access mean?',
    a: [
      `Podu is open now, with a few limits until ${LAUNCH_DATE_TEXT}. Each account can hold up to ${LIMITS.earlyAccessPods} pods. Requests for email (MX), your own nameservers (NS) and reserved names open on launch day, when the limit goes up to ${LIMITS.podsPerUser}. Pods you claim now stay yours.`,
    ],
  },
  {
    id: 'github',
    topic: 'start',
    q: 'Why do I have to sign in with GitHub or GitLab?',
    a: [
      'It ties every pod to a real developer account, which keeps throwaway accounts and abuse out, and lets us check the account age. You get no new password to keep, and we never see your GitHub or GitLab password. The username you first signed in with is shown, partly hidden, as the owner of your pods.',
      'You can use both. If GitHub and GitLab give us the same verified email address, both sign-ins lead to the same Podu account, with the same pods, and we email you when the second one is added. An email address that isn’t verified is never used to join accounts.',
    ],
  },
  {
    id: 'public',
    topic: 'safety',
    q: 'What about my pod is public?',
    a: [
      'Anyone can see a pod in [Look up a pod](/lookup): its name, the owner’s username (partly hidden), where it points, its records, its claim date and its history. Records are shown as they are in DNS, so a target like `you.github.io` shows that name in full. A pod that isn’t pointed yet shows as reserved. Its records are also public in DNS, like those of any domain.',
    ],
  },
];

/** The FAQPage structured data (schema.org): each question with its answer as plain text. */
export function faqJsonLd(items: readonly FaqItem[] = FAQ) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    url: `${SITE_URL}/faq`,
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a.map(plainText).join(' ') },
    })),
  };
}
