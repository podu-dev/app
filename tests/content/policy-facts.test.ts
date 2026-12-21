import { describe, expect, it } from 'vitest';
import { CONTACTS, POLICIES, abuse, acceptableUse, privacy, security, terms } from '@/content/policies';
import { plainText } from '@/content/policies/inline';
import { LIMITS } from '@/lib/pods/service';
import { DANGLING_DAYS } from '@/lib/cron/scan';
import { INACTIVE_DAYS, WARNING_DAYS } from '@/lib/cron/inactive';
import { accountBanned, podTakenDown } from '@/lib/mail/templates';
import { BACKUP_DAYS, KEEP_DAYS, RATE_LIMIT_HOURS, USER_IDLE_MONTHS } from '@/lib/retention';
import { FAQ } from '@/content/site/faq/questions';
import { OFFICIAL_NAMES, OFFICIAL_NAMES_TEXT } from '@/content/policies/official-names';
import { SHARED_TXT_TTL_DAYS } from '@/lib/pods/shared-presets';

const PROVIDERS = /Vercel|Supabase|Turso|Spaceship|Microsoft|Azure|cron-job|Cloudflare|Anthropic|Claude/i;
// Vercel may appear only as a user's host, through the shared verification name its users need (_vercel.podu.dev,
// or the bare label _vercel among the official names).
const withoutUserHostNames = (t: string) => t.replace(/\b_vercel(\.podu\.dev)?\b/g, '');
// Cloudflare may appear only as the maker of Turnstile, the bot check on www's name check and Look up: like
// Google reCAPTCHA, it runs in the visitor's browser and Cloudflare also acts for itself, so Privacy names it.
const withoutTurnstile = (t: string) =>
  t.replace(/Cloudflare(’s)? Turnstile|Cloudflare: Turnstile|With Turnstile, Cloudflare receives|www\.cloudflare\.com\/turnstile-privacy-policy/g, '');

// Ties the numbers the policies promise to the constants the code enforces, so a limit change can't silently
// leave the policy text behind.
const text = (p: (typeof POLICIES)[number]) =>
  plainText([p.summary, ...p.sections.flatMap((s) => s.blocks.flatMap((b) => (typeof b === 'string' ? [b] : b.list)))].join('\n'));
const section = (p: (typeof POLICIES)[number], id: string) => {
  const s = p.sections.find((x) => x.id === id);
  if (!s) throw new Error(`${p.slug} has no section ${id}`);
  return plainText(s.blocks.flatMap((b) => (typeof b === 'string' ? [b] : b.list)).join('\n'));
};

describe('policy facts match the code', () => {
  it('terms state the pod limit, change limit and account age the service enforces', () => {
    const t = text(terms);
    expect(t).toContain(`up to ${LIMITS.podsPerUser} pods`);
    expect(t).toContain(`up to ${LIMITS.changesPerHour} pod changes per hour`);
    expect(t).toContain(`at least ${LIMITS.minAccountAgeDays} days old`);
    // Either provider; one account and one pod limit per person.
    expect(t).toContain('You sign in with GitHub or GitLab. The account you sign in with must be at least 30 days old.');
    expect(t).toContain('signing in with a second provider gives you no extra pods');
    expect(t).not.toMatch(/GitHub account/);
  });

  it('no policy names a different default pod limit', () => {
    for (const p of POLICIES) {
      for (const m of text(p).matchAll(/\b(\d+) pods\b/g)) expect(Number(m[1]), p.slug).toBe(LIMITS.podsPerUser);
    }
  });

  it('the scan and release periods match the cron constants (terms, privacy, abuse)', () => {
    for (const p of [terms, privacy, abuse]) {
      const t = text(p);
      expect(t, p.slug).toContain(`${DANGLING_DAYS} days`);
      expect(t, p.slug).toContain(`${INACTIVE_DAYS} days`);
      expect(t, p.slug).toContain(`${WARNING_DAYS} days after`);
    }
  });
});

describe('legal compliance points', () => {
  it('/abuse names the DSA points of contact and the language', () => {
    const t = section(abuse, 'points-of-contact');
    expect(t).toContain('Digital Services Act');
    expect(t).toContain('Articles 11 and 12');
    for (const c of [CONTACTS.legal, CONTACTS.support, CONTACTS.abuse]) expect(t).toContain(c);
    expect(t).toContain('English');
  });

  it('appeals go to abuse@ within 30 days of the decision, a person reviews, a reply within 30 days', () => {
    const t = section(abuse, 'appeals');
    expect(t).toContain(CONTACTS.abuse);
    expect(t).toContain('within 30 days of the decision');
    expect(t).toContain('not involved in the first decision');
    expect(t).toContain('reply within 30 days with the outcome and the reason');
    for (const p of POLICIES) expect(text(p), p.slug).not.toMatch(/reply(ing)? to our email/i);
    // The owner mails send appeals to the same address with the same deadline.
    for (const m of [podTakenDown('x', 'y'), accountBanned('x', 'y', [])]) {
      expect(m.text).toContain(CONTACTS.abuse);
      expect(m.text).toContain('within 30 days');
    }
  });

  it('transparency counts are published monthly, by reason, at www.podu.dev/transparency; counts only', () => {
    const t = section(abuse, 'transparency');
    expect(t).toContain('by reason, at www.podu.dev/transparency.');
    expect(JSON.stringify(abuse.sections.find((x) => x.id === 'transparency'))).toContain('[www.podu.dev/transparency](https://www.podu.dev/transparency)');
    expect(t).toContain('each month, by reason');
    expect(t).toContain('It shows counts only.');
    expect(t).toContain('and the people who send them, are never published.');
    expect(t).not.toMatch(/github|register|takedowns\.json|every night/i);
  });

  it('scans: checked when pointed or repointed, daily for the week after that, then about once a week (terms, abuse)', () => {
    const when = 'when it is pointed or repointed, every day for the week after that, and then about once a week';
    expect(section(terms, 'inactive-pods')).toContain(when);
    expect(section(abuse, 'scans')).toContain(when);
    for (const p of [terms, privacy, abuse]) expect(text(p), p.slug).not.toMatch(/scan (every )?pods? about once a week|weekly scans/);
  });

  it('the AI page check: the week after pointing only, public page only, flags for a person, never takes a pod down, never named', () => {
    expect(section(abuse, 'scans')).toContain('In the week after a pod is pointed or repointed, an AI service also reads its public page to spot phishing. It only flags the pod for a person to review and never takes a pod down by itself.');
    expect(section(terms, 'automated-decisions')).toContain('It makes no decision. It can only flag the pod, and a person reviews every flag.');
    expect(section(privacy, 'automated-decisions')).toContain('A person reviews every flag and decides.');
    expect(section(privacy, 'why')).toContain('the AI page check reads only the pod’s public page and nothing about the account holder');
    expect(section(privacy, 'sharing')).toContain('An AI service reads the public page of each pod in the week after it is pointed or repointed, to spot phishing.');
  });

  it('every policy that decides automatically says a person reviews appeals', () => {
    expect(section(terms, 'automated-decisions')).toContain('reviewed by a person');
    expect(section(privacy, 'automated-decisions')).toContain('reviewed by a person');
    expect(section(abuse, 'scans')).toContain('reviewed by a person');
  });

  it('privacy facts', () => {
    expect(section(privacy, 'why')).toContain('legitimate interests');
    expect(section(privacy, 'sharing')).toContain('Safe Browsing');
    const transfers = section(privacy, 'transfers');
    expect(transfers).toContain('operated from Bangladesh');
    expect(transfers).toContain('no adequacy decision');
    const rights = section(privacy, 'rights');
    for (const s of ['GDPR', 'UK GDPR', 'Bangladesh', 'free of charge', 'confirm your identity']) expect(rights).toContain(s);
    expect(section(privacy, 'what-we-collect')).toContain('which come from that account each time you sign in:');
    expect(section(privacy, 'security')).toContain('where the law requires');
    expect(section(privacy, 'cookies')).toContain('only after you start filling in');
    // Split hosting: sign-in cookies are host-only on dash; www sets none.
    expect(section(privacy, 'cookies')).toContain('They are set only on dash.podu.dev, where you sign in and manage your pods, and are never sent to www.podu.dev or to any pod.');
    expect(section(privacy, 'cookies')).toContain('The public site at www.podu.dev sets no cookies at all.');
    expect(section(privacy, 'cookies')).not.toContain('set only on www.podu.dev');
  });

  it('privacy matches what the code stores, looks up, removes and publishes', () => {
    // Sign-in stores only a verified (GitHub) or confirmed (GitLab) primary email, and links accounts by it.
    const collect = section(privacy, 'what-we-collect');
    expect(collect).toContain('You sign in with GitHub or GitLab.');
    expect(collect).toContain('its primary email address, only if the provider says the address is verified (GitHub) or confirmed (GitLab);');
    expect(collect).toContain('From GitLab we use only your account id, username, account creation date, primary email address and whether that address is confirmed');
    expect(collect).toContain('the new sign-in is added to that account and we email that address to say so. An unverified address is never used for this.');
    expect(collect).toContain('a second provider gives you no extra pods');
    expect(collect).not.toContain('GitHub profile');
    expect(section(privacy, 'sharing')).toContain('GitHub and GitLab: sign-in.');
    expect(section(privacy, 'sharing')).toContain(
      'A public DNS-over-HTTPS resolver looks up pod names during scans and the nameservers you ask for in an NS request.',
    );
    // Podu's own infrastructure providers are described by type, not named.
    // GitHub (sign-in) and Google (reCAPTCHA terms require it, Safe Browsing) stay named.
    expect(withoutTurnstile(section(privacy, 'sharing'))).not.toMatch(PROVIDERS);
    expect(section(security, 'out-of-scope')).not.toMatch(PROVIDERS);
    expect(section(privacy, 'retention')).toContain(
      'we remove its row at once, or within minutes if removing its DNS records has to be retried',
    );
    // The email may come from GitHub's account emails (the primary one), not only the public profile.
    expect(privacy.summary).toContain('You sign in with GitHub or GitLab');
    expect(privacy.summary).not.toContain('GitHub profile');
    expect(section(privacy, 'what-we-collect')).not.toContain('come from your GitHub profile');
    expect(section(privacy, 'public')).toContain('The pod lookup page and its public API show a pod’s owner (the username of the account they first signed in with, partly hidden');
  });

  it('copyright says there is no registered DMCA agent and warns about misrepresentation', () => {
    const t = section(abuse, 'copyright');
    expect(t).toContain('no registered DMCA agent');
    expect(t).toContain('not a US');
    expect(t).toMatch(/misrepresent/i);
  });

  it('no policy promises to reassign a name; the lookup and ban facts are stated', () => {
    for (const p of POLICIES) expect(text(p), p.slug).not.toMatch(/reassign/i);
    expect(text(terms)).toContain('reserve it so it can’t be claimed again');
    expect(text(acceptableUse)).toContain('reserve it so it can’t be claimed again');
    const pub = section(privacy, 'public');
    expect(pub).toContain('“Podu”');
    expect(pub).toContain('clean or flagged');
    expect(pub).toContain('An approved name request becomes a public pod, and the records added by an approved NS or email request are public like any other pod record.');
    expect(text(terms)).toContain('We email you the reason and how to appeal.');
  });
});

describe('email (MX) and nameservers are on request, checked by a person', () => {
  it('terms say so in the summary and the limits', () => {
    expect(plainText(terms.summary)).toContain('Email (MX) records and your own nameservers are added only on request, checked by a person,');
    const limits = section(terms, 'limits');
    expect(limits).toContain('Email (MX) records and NS delegation (pointing a pod at your own nameservers) are added only on request. A person checks each request');
    expect(limits).toContain('Email records can sit only next to A records, not a CNAME.');
    expect(limits).toContain(
      'You can remove email records, or switch back from your own nameservers, yourself at any time, unless the pod is taken down or being deleted.',
    );
  });

  it('the acceptable use policy says requests are checked by a person', () => {
    expect(section(acceptableUse, 'pointing')).toContain(
      'Email (MX) records and your own nameservers are added only on request, and a person checks each request.',
    );
  });

  it('no policy tells users they add MX or nameservers themselves', () => {
    for (const p of POLICIES) {
      const t = text(p);
      expect(t, p.slug).not.toMatch(/\b(add|set|create) (your own |the )?(MX|email|mail) records? (yourself|in My Pods)/i);
      expect(t, p.slug).not.toMatch(/(MX|email) records? (are|is) created automatically/i);
    }
  });

  it('privacy lists what an email request stores and keeps it as long as the code does', () => {
    const collect = section(privacy, 'what-we-collect');
    expect(collect).toContain('our decision note');
    expect(collect).toContain('email (MX) records: the pod, the mail servers with their priorities, the name of your email provider and your reason;');
    expect(collect).toContain('NS delegation: the pod, the nameservers you asked for and your reason;');
    const retention = section(privacy, 'retention');
    // NS and MX requests cascade-delete with their pod; name requests belong to the account (src/db/schema.ts).
    expect(retention).toContain(`NS and email (MX) requests: ${KEEP_DAYS} days after the decision, or sooner if you delete the pod.`);
    expect(retention).toContain(`Special name requests: ${KEEP_DAYS} days after the decision, or sooner if your account is deleted.`);
    expect(section(privacy, 'public')).toContain('the email provider you name are never published');
  });

  it('the abuse policy lists the official podu.dev websites, and says the email names are Podu’s too', () => {
    expect(OFFICIAL_NAMES).toEqual(['www.podu.dev', 'dash.podu.dev', 'podu.dev']);
    const t = section(abuse, 'official-names');
    expect(t).toBe(plainText(OFFICIAL_NAMES_TEXT));
    expect(t).toContain('The only websites Podu runs are www.podu.dev, dash.podu.dev, where you sign in and manage your pods, and podu.dev');
    // Podu also keeps technical names for its own email (PLATFORM_LABELS), so the text must not say "only" those two names.
    expect(t).toContain(
      'Apart from a few technical names that Podu keeps for its own email and services and for domain checks (like _psl, and _vercel, where users publish their own host checks), every other name under podu.dev is a pod run by one of our users',
    );
    expect(t).not.toMatch(/runs only/i);
    // No other podu.dev host is named, and no provider behind Podu's email.
    const hosts = new Set(t.match(/\b[a-z0-9.-]*podu\.dev\b/g));
    expect([...hosts].sort()).toEqual(['dash.podu.dev', 'podu.dev', 'www.podu.dev']);
    expect(t).not.toMatch(/Microsoft|Outlook|Office|Exchange|Azure|autodiscover|mta-sts/i);
  });

  it('no policy names a provider Podu itself runs on', () => {
    // Vercel is also a host users pick. It appears only inside the name _vercel.podu.dev, where its users publish
    // their verification value.
    for (const p of POLICIES) expect(withoutTurnstile(withoutUserHostNames(text(p))), p.slug).not.toMatch(PROVIDERS);
    for (const p of POLICIES.filter((x) => x !== privacy)) expect(text(p), p.slug).not.toContain('Turnstile');
    expect(text(terms)).toContain('_vercel.podu.dev');
  });
});

describe('TXT, host verification, email authentication and request rules', () => {
  it('terms: TXT on the pod name for A-record pods, underscore names, no other sub-names or wildcards', () => {
    const limits = section(terms, 'limits');
    expect(limits).toContain('TXT records can sit on the pod name only when the pod points at your own server with A records.');
    expect(limits).toContain('Other TXT records go on names that start with an underscore, like _atproto.your-pod.');
    expect(limits).toContain('No other names under your pod and no wildcards.');
  });

  it('terms and privacy: the host verification value is public at _vercel.podu.dev and removed after the set days', () => {
    const shared = `published in a shared DNS record at _vercel.podu.dev`;
    expect(section(terms, 'limits')).toContain(shared);
    expect(section(terms, 'limits')).toContain(`removed after ${SHARED_TXT_TTL_DAYS} days`);
    const pub = section(privacy, 'public');
    expect(pub).toContain(shared);
    expect(pub).toContain('It is public in DNS and shown with your pod in Look up');
    expect(pub).toContain(`removed after ${SHARED_TXT_TTL_DAYS} days`);
    expect(pub).toContain('Email authentication records (SPF, DMARC and DKIM) are public DNS data');
    expect(section(privacy, 'what-we-collect')).toContain('host verification values');
    expect(section(privacy, 'retention')).toContain(`Host verification values: ${SHARED_TXT_TTL_DAYS} days after you add them`);
  });

  it('terms: email authentication records only while email is approved, and they go with it', () => {
    const limits = section(terms, 'limits');
    expect(limits).toContain('Email authentication records (SPF, DMARC and DKIM) are allowed only while the pod has approved email (MX) records.');
    expect(limits).toContain('Removing email removes them too.');
  });

  it('terms and AUP: requests approved unless the name is tied to a brand or trademark, and they stay', () => {
    const rule = 'approved unless the pod name is tied to a well-known brand or trademark';
    const stays = 'Approved email and nameservers stay while you keep the pod, unless the pod is taken down';
    for (const t of [section(terms, 'limits'), section(acceptableUse, 'pointing')]) {
      expect(t).toContain(rule);
      expect(t).toContain(stays);
    }
    expect(plainText(terms.summary)).toContain(rule);
    for (const p of POLICIES) expect(text(p), p.slug).not.toMatch(/we can refuse one|say truthfully what they are for/i);
  });

  it('deleting pods names the takedown exception, and nothing says a pod can be deleted "at any time"', () => {
    expect(plainText(terms.summary)).toContain('You can delete your pods in My Pods, except a pod that is taken down, and then your account in Account and data.');
    expect(section(terms, 'ending')).toContain('You can delete any of your pods in My Pods, except a pod that is taken down: it stays until we release it.');
    for (const p of POLICIES) {
      for (const sentence of text(p).split(/(?<=\.)\s/)) {
        if (/\bdelete\b/i.test(sentence) && /at any time/.test(sentence)) expect(sentence, p.slug).toMatch(/unless/);
      }
    }
  });

  it('terms: Podu never issues, stores or sees certificates or private keys', () => {
    expect(section(terms, 'the-service')).toContain(
      'Podu never issues, stores or sees certificates or private keys. Your host, or your own server, issues the HTTPS certificate for your pod.',
    );
  });
});

describe('retention, self-service deletion and backups', () => {
  const retention = () => section(privacy, 'retention');

  it('privacy states the agreed retention table with the numbers the prune uses', () => {
    const r = retention();
    expect(r).toContain(`Audit log, including what our scans did: ${KEEP_DAYS} days.`);
    expect(r).toContain(`Hashed IP addresses for rate limits: ${RATE_LIMIT_HOURS} hours.`);
    expect(r).toContain(`Abuse reports: ${KEEP_DAYS} days after the report is closed. A report that led to a takedown is kept while the pod stays taken down.`);
    expect(r).toContain(`we delete it ${USER_IDLE_MONTHS} months after your last sign-in`);
    expect(r).toContain(`Its history stays in the audit log for ${KEEP_DAYS} days.`);
    expect(r).toContain('Takedown and ban details are kept on the pod and the account for as long as the takedown or ban lasts.');
    // A deleted pod leaves Look up at once; nothing keeps an older public copy.
    expect(r).toContain('It leaves Look up at once, and its DNS records go within minutes.');
    expect(r).not.toMatch(/git history|nightly export/);
    expect(plainText(privacy.summary)).toContain(`deleted after ${KEEP_DAYS} days`);
    for (const p of POLICIES) expect(text(p), p.slug).not.toMatch(/Audit log: 12 months|within 12 months|12 months after the (decision|report)/);
  });

  it('backups: "backup providers", the last 14 daily copies, no logs or visitor/sign-in IPs, pod IPv4 records included, never named', () => {
    const r = retention();
    expect(r).toContain('Backups: backup providers keep a copy of accounts, pods with their records, open and approved requests, takedown and ban details, and a record of the DNS entries Podu created, made every night.');
    expect(r).toContain(`We keep the last ${BACKUP_DAYS} nightly copies; older copies are deleted, so deleted data leaves the backups once ${BACKUP_DAYS} newer copies exist.`);
    // Retention is by count, so no promise of a fixed number of days.
    for (const p of POLICIES) expect(text(p), p.slug).not.toMatch(/leaves the backups within|daily copies/);
    expect(r).toContain('Backups hold no logs and no IP addresses of visitors or of people signing in.');
    expect(r).toContain('They do include the IPv4 addresses you put in your pods’ records, because those are part of the pods’ public DNS records.');
    // Never the old blanket claim: pod A records are IPv4 addresses and are backed up.
    for (const p of POLICIES) expect(text(p), p.slug).not.toMatch(/no logs and no IP addresses\./);
    const sharing = section(privacy, 'sharing');
    expect(sharing).toContain('Backup providers store the nightly copies of our database');
    expect(sharing).toContain('They hold no logs and no IP addresses of visitors or of people signing in.');
    for (const p of POLICIES) expect(text(p), p.slug).not.toMatch(/turso|libsql/i);
  });

  it('self-service deletion: pods first, then Delete my account in Account and data; privacy@ for taken-down pods and bans', () => {
    const rights = section(privacy, 'rights');
    expect(rights).toContain('In My Pods, delete your pods first: a pod that was taken down can’t be deleted by its owner.');
    expect(rights).toContain('With no pods left, open Account and data on dash.podu.dev, choose Delete my account and type your username.');
    expect(rights).toContain('A banned account can’t be deleted this way');
    expect(rights).toContain(CONTACTS.privacy);
    const ending = section(terms, 'ending');
    expect(ending).toContain('you can delete your account in Account and data on dash.podu.dev (Delete my account)');
    for (const p of POLICIES) expect(text(p), p.slug).not.toMatch(/account (yourself )?in My Pods/);
    expect(ending).toContain(CONTACTS.privacy);
    const faq = plainText(FAQ.find((f) => f.id === 'delete-account')!.a.join(' '));
    expect(faq).toContain('Delete your pods first.');
    expect(faq).toContain('choose Delete my account and type your username');
    expect(faq).toContain(CONTACTS.privacy);
    expect(faq).toContain(`${USER_IDLE_MONTHS} months after your last sign-in`);
  });

  it('the transparency page lists every month (the audit log no longer covers them)', () => {
    const t = section(abuse, 'transparency');
    expect(t).toContain('It lists each month that had a takedown or release, including the current month so far.');
    expect(t).not.toContain('12 months');
  });

  it('reports go to /report, and the operator is never called a company', () => {
    for (const p of POLICIES) {
      const all = [p.summary, ...p.sections.flatMap((s) => s.blocks.flatMap((b) => (typeof b === 'string' ? [b] : b.list)))].join('\n');
      expect(all, p.slug).not.toContain('/abuse#report');
      expect(text(p), p.slug).not.toMatch(/Instructorium,? (a |an )?(company|registered|Ltd|limited|LLC|Inc)/i);
      expect(text(p), p.slug).not.toMatch(/\b(Ltd|LLC|Inc\.|registered company)\b/);
    }
    expect(FAQ.flatMap((f) => f.a).join('\n')).not.toContain('/abuse#report');
  });
});
