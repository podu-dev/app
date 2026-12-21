import type { AiCheck } from '@/db/schema';
import { dashUrl } from '@/lib/origins';
import { loginText, type ProviderLogin } from '@/lib/account/provider-login';
import { RESERVE_DAYS } from '@/lib/pods/constants';
import { line, renderMail, type Button, type Fact, type Head, type Quote, type RenderedMail, type Status, type Tone } from './layout';

/** Mail templates: each one an HTML mail and its plain-text version. Pure functions of their fields and the configured origins. */

export type MailContent = RenderedMail;

// Links are built when a mail is made: dashboard pages (My Pods, claim, Admin) on the dashboard origin (AUTH_URL,
// src/lib/origins.ts); the footer links to the public site.
const addr = (name: string) => `${name}.podu.dev`;
const day = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const dm = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);
const enc = encodeURIComponent;

const WHY = {
  pod: "You got this because it's about a pod in your Podu account.",
  account: "You got this because it's about your Podu account.",
  admin: "Sent to Podu's admin address.",
} as const;

const status = (word: string, tone: Tone): Status => ({ word, tone });
const RESERVED = status('Reserved', 'bridge');
const LIVE = status('Live', 'pea');
const RELEASED = status('Released', 'muted');
const APPROVED = status('Approved', 'pea');
const NOT_APPROVED = status('Not approved', 'muted');
const ADMIN = status('Admin', 'bridge');
const ALERT = status('Admin alert', 'danger');

const pod = (name: string): Head => ({ kind: 'address', value: addr(name) });
const NO_HEAD: Head = { kind: 'none' };
const note = (n?: string): Quote | undefined => (n ? { label: 'Note from Podu', text: n } : undefined);
const reason = (text: string): Quote => ({ label: 'Reason', text });
/** A user as mails show them: "GitHub @alice" with the provider, "@alice" from a bare login. Plain text, never an icon. */
export type MailLogin = string | ProviderLogin;
const who = (w: MailLogin): string => (typeof w === 'string' ? `@${line(w)}` : loginText({ provider: w.provider, login: line(w.login) }));
const from = (login: MailLogin): Fact => ({ label: 'From', value: who(login) });

const myPods = (): Button => ({ label: 'Open My Pods', url: dashUrl('/pods') });
const podPage = (label: string, name: string): Button => ({ label, url: dashUrl(`/pods/${enc(name)}`) });
const claimPod = (): Button => ({ label: 'Claim a pod', url: dashUrl('/claim') });
const review = (type: 'ns' | 'mx' | 'name'): Button => ({ label: 'Review in Admin', url: dashUrl(`/admin/queue?type=${type}`) });
const openAdmin = (): Button => ({ label: 'Open Admin', url: dashUrl('/admin') });

type Parts = {
  subject: string;
  status: Status;
  head: Head;
  heading: string;
  body?: string[];
  facts?: Fact[];
  quote?: Quote;
  button?: Button;
  after?: string[];
  why: keyof typeof WHY;
};
const mail = ({ body = [], why, ...rest }: Parts): MailContent => renderMail({ ...rest, body, why: WHY[why] });

export const podLive = (name: string) =>
  mail({
    subject: `${addr(name)} is live`,
    status: LIVE,
    head: pod(name),
    heading: 'Your pod is live',
    body: ['Its DNS records are in place. Most people will reach it within a few minutes.'],
    button: myPods(),
    why: 'pod',
  });

export const podNotReaching = (name: string, since: Date) =>
  mail({
    subject: `${addr(name)} isn't reaching its target`,
    status: status("Can't reach target", 'danger'),
    head: pod(name),
    heading: "We can't reach your pod's target",
    body: [
      'Your host may be down, or its address may have changed. Fix the host or update the pod.',
      'If the target stops answering in DNS for 14 days, we release the name so nobody else can take it over. In any other case we warn you first.',
    ],
    facts: [{ label: 'Failing since', value: day(since), mono: true }],
    button: myPods(),
    why: 'pod',
  });

export const inactiveWarning = (name: string, releaseDate: Date) =>
  mail({
    subject: `${addr(name)} will be released on ${day(releaseDate)}`,
    status: status(`Release on ${dm(releaseDate)}`, 'danger'),
    head: pod(name),
    heading: `Your pod will be released on ${dm(releaseDate)}`,
    body: ["It hasn't reached its target for 90 days. Fix the target or update the pod before that date to keep it."],
    facts: [
      { label: 'Release date', value: day(releaseDate), mono: true },
      { label: 'Unreachable for', value: '90 days', mono: true },
    ],
    button: myPods(),
    why: 'pod',
  });

const PENDING_FREE = "We're removing its records now, and the name will be free in a few minutes.";
const RELEASE_BODY = {
  dangling: {
    done: 'Its target stopped answering in DNS for 14 days. A name that points at nothing can be taken over, so we removed its records. The name is free again.',
    pending: `Its target stopped answering in DNS for 14 days. A name that points at nothing can be taken over, so we released it. ${PENDING_FREE}`,
  },
  inactive: {
    done: "It didn't reach its target for over 90 days, and still couldn't 14 days after our warning. Its records are gone and the name is free again.",
    pending: `It didn't reach its target for over 90 days, and still couldn't 14 days after our warning. ${PENDING_FREE}`,
  },
} as const;

/** `pending`: the DNS removal was left to the sync (the provider failed), so the records are not gone yet. */
export const podReleased = (name: string, cause: 'dangling' | 'inactive', opts: { pending?: boolean } = {}) =>
  mail({
    subject: `${addr(name)} has been released`,
    status: RELEASED,
    head: pod(name),
    heading: 'We released your pod',
    body: [RELEASE_BODY[cause][opts.pending ? 'pending' : 'done']],
    button: claimPod(),
    why: 'pod',
  });

/**
 * Sent on a claim and on an approved name request (`approved`, with the admin's note). `until`: end of the pointing
 * clock (RESERVE_DAYS). Only a CNAME or A record stops it.
 */
export const podReserved = (name: string, until: Date, opts: { approved?: boolean; note?: string } = {}) =>
  mail({
    subject: `${addr(name)} is yours`,
    status: RESERVED,
    head: pod(name),
    heading: `${opts.approved ? 'Approved. ' : ''}Point your pod by ${dm(until)}`,
    body: [
      opts.approved
        ? 'Your request was approved. Add a CNAME or A record for your host before the date below, or the name is released.'
        : "Add a CNAME or A record for your host. If the pod isn't pointed by then, the name is released and anyone can claim it.",
    ],
    facts: [
      { label: 'Point by', value: day(until), mono: true },
      ...(opts.approved ? [] : [{ label: 'Counts', value: 'CNAME or A record' }]),
    ],
    quote: note(opts.note),
    button: podPage('Point your pod', name),
    why: 'pod',
  });

/** The 7-day and 1-day reminders before an unpointed pod is released. */
export const reserveReminder = (name: string, daysLeft: number, until: Date) =>
  mail({
    subject: `${days(daysLeft)} left to point ${addr(name)}`,
    status: status(`${days(daysLeft)} left`, daysLeft === 1 ? 'danger' : 'bridge'),
    head: pod(name),
    heading: daysLeft === 1 ? 'Last day to point your pod' : `${days(daysLeft)} left to point your pod`,
    body: [`Add a CNAME or A record by ${day(until)}, or the name is released. A TXT record on its own doesn't count.`],
    button: podPage('Point your pod', name),
    why: 'pod',
  });

/** `pending`: the DNS removal was left to the sync, so the name is not free yet. */
export const reserveReleased = (name: string, opts: { pending?: boolean } = {}) =>
  mail({
    subject: `${addr(name)} has been released`,
    status: RELEASED,
    head: pod(name),
    heading: 'We released your pod',
    body: [
      opts.pending
        ? `It wasn't pointed within ${days(RESERVE_DAYS)}. We're removing its records now. In a few minutes anyone can claim the name, you included.`
        : `It wasn't pointed within ${days(RESERVE_DAYS)}. Anyone can claim the name now, you included.`,
    ],
    button: { label: 'Claim it again', url: dashUrl(`/claim?name=${enc(name)}`) },
    why: 'pod',
  });

export const podTakenDown = (name: string, takedownReason: string, appeal = 'abuse@podu.dev') =>
  mail({
    subject: `${addr(name)} has been taken down`,
    status: status('Taken down', 'danger'),
    head: pod(name),
    heading: 'We took down your pod',
    body: ['We removed its DNS records.'],
    quote: reason(takedownReason),
    after: [`To appeal, write to ${line(appeal)} within 30 days with the pod name and why. A person will review it and reply.`],
    why: 'pod',
  });

export const adminNsRequest = (name: string, login: MailLogin, nameservers: string[], requestReason: string) =>
  mail({
    subject: `NS request for ${addr(name)}`,
    status: ADMIN,
    head: pod(name),
    heading: 'New nameserver request',
    facts: [from(login), { label: 'Nameservers', value: nameservers.map(line).join('\n'), mono: true }],
    quote: reason(requestReason),
    button: review('ns'),
    why: 'admin',
  });

export const nsDecision = (name: string, approved: boolean, decisionNote?: string) =>
  approved
    ? mail({
        subject: `Nameservers approved for ${addr(name)}`,
        status: APPROVED,
        head: pod(name),
        heading: 'Your nameservers are set',
        body: ['The pod now points at your nameservers. It can take a few minutes to reach everyone.'],
        quote: note(decisionNote),
        button: myPods(),
        why: 'pod',
      })
    : mail({
        subject: `Nameserver request for ${addr(name)} not approved`,
        status: NOT_APPROVED,
        head: pod(name),
        heading: "We didn't approve your nameserver request",
        body: ['Your pod keeps its current records.'],
        quote: note(decisionNote),
        button: myPods(),
        why: 'pod',
      });

export const adminMxRequest = (name: string, login: MailLogin, provider: string, mailServers: { priority: number; host: string }[], requestReason: string) =>
  mail({
    subject: `Email (MX) request for ${addr(name)}`,
    status: ADMIN,
    head: pod(name),
    heading: 'New email (MX) request',
    facts: [
      from(login),
      { label: 'Provider', value: line(provider) },
      { label: 'Mail servers', value: mailServers.map((m) => `${m.priority} ${line(m.host)}`).join('\n'), mono: true },
    ],
    quote: reason(requestReason),
    button: review('mx'),
    why: 'admin',
  });

export const mxDecision = (name: string, approved: boolean, decisionNote?: string) =>
  approved
    ? mail({
        subject: `Email (MX) records approved for ${addr(name)}`,
        status: APPROVED,
        head: pod(name),
        heading: 'Your email records are set',
        body: ['The pod now has your MX records. You can also add SPF, DMARC and DKIM records from the pod page.'],
        quote: note(decisionNote),
        button: podPage('Open your pod', name),
        why: 'pod',
      })
    : mail({
        subject: `Email (MX) request for ${addr(name)} not approved`,
        status: NOT_APPROVED,
        head: pod(name),
        heading: "We didn't approve your email request",
        body: ['Your pod keeps its current records.'],
        quote: note(decisionNote),
        button: myPods(),
        why: 'pod',
      });

export const adminNameRequest = (name: string, login: MailLogin, requestReason: string) =>
  mail({
    subject: `Name request for ${addr(name)}`,
    status: ADMIN,
    head: pod(name),
    heading: 'New name request',
    facts: [from(login)],
    quote: reason(requestReason),
    button: review('name'),
    why: 'admin',
  });

export const nameDecision = (name: string, approved: boolean, decisionNote?: string) =>
  approved
    ? mail({
        subject: `${addr(name)} is yours`,
        status: APPROVED,
        head: pod(name),
        heading: 'The name is yours',
        body: ['Your request was approved and the pod is in My Pods.'],
        quote: note(decisionNote),
        button: myPods(),
        why: 'pod',
      })
    : mail({
        subject: `Name request for ${addr(name)} not approved`,
        status: NOT_APPROVED,
        head: pod(name),
        heading: "We didn't approve this name",
        body: ['You can claim a different name at any time.'],
        quote: note(decisionNote),
        button: claimPod(),
        why: 'account',
      });

export const adminSafeBrowsing = (name: string, target: string) =>
  mail({
    subject: `Safe Browsing suspended ${addr(name)}`,
    status: ALERT,
    head: pod(name),
    heading: 'Safe Browsing flagged a pod',
    body: ['We suspended the pod and removed its DNS records.'],
    facts: [{ label: 'Target', value: line(target), mono: true }],
    button: { label: 'Review in Admin', url: dashUrl('/admin') },
    why: 'admin',
  });

const AI_VERDICT: Record<AiCheck['verdict'], string> = { phishing: 'Phishing', suspicious: 'Suspicious', clean: 'Clean', unreadable: 'Unreadable' };

/** The AI page check flagged a pod in its first week. Nothing was changed: a person decides. */
export const adminAiFlag = (name: string, check: AiCheck) =>
  mail({
    subject: `AI page check flagged ${addr(name)}`,
    status: ALERT,
    head: pod(name),
    heading: 'The AI page check flagged a pod',
    body: ['Nothing was changed. Review the pod and take it down if needed.'],
    facts: [
      { label: 'Verdict', value: AI_VERDICT[check.verdict] },
      ...(check.brand ? [{ label: 'Brand', value: line(check.brand) }] : []),
      { label: 'Reason', value: line(check.reason) },
      { label: 'Page', value: line(check.url), mono: true },
    ],
    button: { label: 'Review in Admin', url: dashUrl(`/admin/pods/${enc(name)}`) },
    why: 'admin',
  });

export const adminSyncCap = (count: number) =>
  mail({
    subject: 'DNS sync stopped at the deletion cap',
    status: ALERT,
    head: NO_HEAD,
    heading: 'DNS sync deleted nothing',
    body: ['It found more records to delete than the cap allows, so it stopped. Check the zone and the journal before the next run.'],
    facts: [{ label: 'Records to delete', value: String(count), mono: true }],
    button: openAdmin(),
    why: 'admin',
  });

/** A shared verification set could not be written because a record set Podu did not create holds the name. */
export const adminSharedTxtRefused = (label: string) =>
  mail({
    subject: `Shared verification set not written: ${line(label)}.podu.dev`,
    status: ALERT,
    head: { kind: 'address', value: `${line(label)}.podu.dev` },
    heading: "The shared TXT set wasn't written",
    body: [
      'The DNS provider refused it for good, for example because a record set made by hand holds that name. Podu never overwrites it. New values wait until the name is free.',
    ],
    button: openAdmin(),
    why: 'admin',
  });

export type DeskGaveUp = { reportId: number; podName: string | null; lastError: string | null };
const DESK_LIST_MAX = 20;
/**
 * Podu Desk refused reports or decisions for good, or they still failed after 3 days. One mail per delivery run (at
 * most 20 listed, the rest counted). `lastError` is a short code (http_400, timeout).
 */
export const adminDeskGaveUp = (items: DeskGaveUp[]) => {
  const shown = items.slice(0, DESK_LIST_MAX);
  const more = items.length - shown.length;
  const row = (i: DeskGaveUp): Fact => {
    const error = line(i.lastError ?? '') || 'unknown';
    return {
      label: `Report ${i.reportId}`,
      value: i.podName ? `${addr(line(i.podName))}  ${error}` : error,
      mono: true,
      url: dashUrl(`/admin/reports/${enc(String(i.reportId))}`),
    };
  };
  const subject = items.length === 1 ? `Report ${items[0].reportId} didn't reach Podu Desk` : `${items.length} reports didn't reach Podu Desk`;
  return mail({
    subject,
    status: ALERT,
    head: NO_HEAD,
    heading: subject,
    body: ['Podu stopped retrying. The reports are still in Admin; handle them there or open the Desk tickets by hand.'],
    facts: [...shown.map(row), ...(more > 0 ? [{ label: `and ${more} more`, value: '' }] : [])],
    button: { label: 'Open reports', url: dashUrl('/admin/reports') },
    why: 'admin',
  });
};

/** Podu Desk answered 401 (signature refused). Sent at most once a day; delivery keeps retrying. */
export const adminDeskUnauthorized = () =>
  mail({
    subject: 'Podu Desk refuses the intake signature',
    status: ALERT,
    head: NO_HEAD,
    heading: 'Podu Desk answered 401',
    body: [
      'The shared secret PODU_DESK_INTAKE_SECRET, or the server clock, differs between the app and Desk. Reports stay queued and retry for 3 days.',
    ],
    why: 'admin',
  });

/** Owner mail for a ban: the ban, the reason, the pods taken down with it and how to appeal. */
export const accountBanned = (login: MailLogin, banReason: string, podNames: string[], appeal = 'abuse@podu.dev') =>
  mail({
    subject: 'Your Podu account has been banned',
    status: status('Account banned', 'danger'),
    head: { kind: 'address', value: who(login) },
    heading: 'We banned your Podu account',
    body: ["It can't claim or change pods any more."],
    facts: podNames.length ? [{ label: 'Pods taken down', value: podNames.map((n) => addr(line(n))).join('\n'), mono: true }] : undefined,
    quote: reason(banReason),
    after: [`To appeal, write to ${line(appeal)} within 30 days with your username and why. A person will review it and reply.`],
    why: 'account',
  });

const utcTime = (d: Date) =>
  `${day(d)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })} UTC`;

/**
 * To the account's address when a sign-in through another provider was linked to it by the same verified email.
 * `provider` is the provider's name (GitLab), `login` the username there.
 */
export const providerLinked = (provider: string, login: string, at: Date, security = 'security@podu.dev') =>
  mail({
    subject: `${line(provider)} was linked to your Podu account`,
    status: status('Sign-in added', 'bridge'),
    head: NO_HEAD,
    heading: `You can now sign in with ${line(provider)}`,
    body: [
      `Someone signed in to Podu with a ${line(provider)} account that has the same verified email address as your Podu account, so we added it to your account. It sees the same pods and limits.`,
    ],
    facts: [
      { label: 'Account', value: `${line(provider)} @${line(login)}` },
      { label: 'Linked', value: utcTime(at), mono: true },
    ],
    button: myPods(),
    after: [`If this wasn't you, write to ${line(security)} straight away.`],
    why: 'account',
  });

/** Admin › Email › Send test mail: fixed text, to MAIL_ADMIN_TO only. */
export const mailTest = () =>
  mail({
    subject: 'Podu test mail',
    status: ADMIN,
    head: NO_HEAD,
    heading: 'Podu can send mail',
    body: ['You sent this from Admin › Email.'],
    button: { label: 'Open Admin › Email', url: dashUrl('/admin/mail') },
    why: 'admin',
  });

/**
 * To Podu's own address on every new admin session, so a sign-in nobody expected is seen at once. `provider` is the
 * provider's name (GitHub), `login` the username there. `twoFactorUnknown`: the provider did not say whether
 * two-factor authentication is on.
 */
export const adminSignIn = (provider: string, login: string, at: Date, twoFactorUnknown: boolean, security = 'security@podu.dev') => {
  const who = `${line(provider)} @${line(login)}`;
  return mail({
    subject: `Admin sign-in to Podu at ${utcTime(at)} with ${who}`,
    status: ALERT,
    head: NO_HEAD,
    heading: 'Someone signed in to Admin',
    body: [`Admin was opened with ${who}. The admin session lasts 12 hours at most.`, ...(twoFactorUnknown ? [`${line(provider)} did not report two-factor status for this account.`] : [])],
    facts: [
      { label: 'Account', value: who },
      { label: 'Signed in', value: utcTime(at), mono: true },
      { label: 'Two-factor', value: twoFactorUnknown ? 'Not reported' : 'On' },
    ],
    after: [`If this wasn't you, end the admin sessions in the database and write to ${line(security)} straight away.`],
    why: 'admin',
  });
};
