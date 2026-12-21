/**
 * Sample renders of every app mail template and branch, for the preview script (scripts/email-previews.mts) and its
 * smoke test. Pure apart from the origins: the dashboard and public site origins are set to production for the render
 * only and restored afterwards, so links read as they will in a real mail. Nothing is sent.
 */
import * as t from '@/lib/mail/templates';

export type Preview = { name: string; template: string; subject: string; text: string; html: string };

const POD = 'alice-portfolio';
const LOGIN = 'alice';
/** The user as admin and account mails show them: "GitHub @alice". */
const WHO = { provider: 'github', login: LOGIN } as const;
const SINCE = new Date('2026-11-20T09:00:00Z');
const UNTIL = new Date('2026-12-08T09:00:00Z');
const RELEASE = new Date('2026-12-09T09:00:00Z');

export const PREVIEW_ORIGINS = { AUTH_URL: 'https://dash.podu.dev', PUBLIC_SITE_URL: 'https://www.podu.dev' } as const;

/** [file name stem, template export name, render]. Stems are `app-<template>[-variant]`. */
type Sample = [stem: string, template: keyof typeof t, render: () => t.MailContent];

const SAMPLES: Sample[] = [
  ['podLive', 'podLive', () => t.podLive(POD)],
  ['podNotReaching', 'podNotReaching', () => t.podNotReaching(POD, SINCE)],
  ['inactiveWarning', 'inactiveWarning', () => t.inactiveWarning(POD, RELEASE)],
  ['podReleased-dangling', 'podReleased', () => t.podReleased(POD, 'dangling')],
  ['podReleased-dangling-pending', 'podReleased', () => t.podReleased(POD, 'dangling', { pending: true })],
  ['podReleased-inactive', 'podReleased', () => t.podReleased(POD, 'inactive')],
  ['podReserved', 'podReserved', () => t.podReserved(POD, UNTIL)],
  [
    'podReserved-approved-note',
    'podReserved',
    () => t.podReserved(POD, UNTIL, { approved: true, note: 'Looks good. Have fun with the portfolio!' }),
  ],
  ['reserveReminder-7', 'reserveReminder', () => t.reserveReminder(POD, 7, UNTIL)],
  ['reserveReminder-1', 'reserveReminder', () => t.reserveReminder(POD, 1, UNTIL)],
  ['reserveReleased', 'reserveReleased', () => t.reserveReleased(POD)],
  ['reserveReleased-pending', 'reserveReleased', () => t.reserveReleased(POD, { pending: true })],
  ['podTakenDown', 'podTakenDown', () => t.podTakenDown(POD, 'The target hosted a phishing page copying a bank sign-in form.')],
  ['accountBanned', 'accountBanned', () => t.accountBanned(WHO, 'Repeated phishing pods after a warning.', [POD, 'alice-docs'])],
  ['accountBanned-no-pods', 'accountBanned', () => t.accountBanned(WHO, 'Spam requests from many accounts.', [])],
  ['providerLinked', 'providerLinked', () => t.providerLinked('GitLab', LOGIN, new Date('2027-03-01T12:34:00Z'))],
  ['nsDecision-approved', 'nsDecision', () => t.nsDecision(POD, true)],
  ['nsDecision-rejected', 'nsDecision', () => t.nsDecision(POD, false, 'The name matches a well-known brand.')],
  ['mxDecision-approved', 'mxDecision', () => t.mxDecision(POD, true)],
  ['mxDecision-rejected', 'mxDecision', () => t.mxDecision(POD, false)],
  ['nameDecision-approved', 'nameDecision', () => t.nameDecision(POD, true)],
  ['nameDecision-rejected', 'nameDecision', () => t.nameDecision(POD, false)],
  [
    'adminNsRequest',
    'adminNsRequest',
    () => t.adminNsRequest(POD, WHO, ['ns1.example-dns.net', 'ns2.example-dns.net'], 'I run my own DNS for this project.'),
  ],
  [
    'adminMxRequest',
    'adminMxRequest',
    () =>
      t.adminMxRequest(
        POD,
        WHO,
        'Zoho Mail',
        [
          { priority: 10, host: 'mx.zoho.eu' },
          { priority: 20, host: 'mx2.zoho.eu' },
        ],
        'Contact address for my portfolio.',
      ),
  ],
  ['adminNameRequest', 'adminNameRequest', () => t.adminNameRequest(POD, WHO, 'It is my own name.')],
  ['adminSafeBrowsing', 'adminSafeBrowsing', () => t.adminSafeBrowsing(POD, 'alice.github.io')],
  ['adminAiFlag', 'adminAiFlag', () => t.adminAiFlag(POD, { at: '2027-03-01T12:00:00.000Z', verdict: 'phishing', brand: 'Example Bank', reason: 'A bank sign-in form that posts to another host.', url: 'https://alice-portfolio.podu.dev/', flaggedAt: '2027-03-01T12:00:00.000Z' })],
  ['adminSyncCap', 'adminSyncCap', () => t.adminSyncCap(42)],
  ['adminSharedTxtRefused', 'adminSharedTxtRefused', () => t.adminSharedTxtRefused('_vercel')],
  ['adminDeskGaveUp-1', 'adminDeskGaveUp', () => t.adminDeskGaveUp([{ reportId: 1042, podName: POD, lastError: 'http_400' }])],
  [
    'adminDeskGaveUp-3',
    'adminDeskGaveUp',
    () =>
      t.adminDeskGaveUp([
        { reportId: 1042, podName: POD, lastError: 'http_400' },
        { reportId: 1043, podName: null, lastError: 'timeout' },
        { reportId: 1047, podName: 'bob', lastError: 'http_500' },
      ]),
  ],
  ['adminDeskUnauthorized', 'adminDeskUnauthorized', () => t.adminDeskUnauthorized()],
  ['adminSignIn', 'adminSignIn', () => t.adminSignIn('GitHub', LOGIN, new Date('2027-03-01T12:34:00Z'), false)],
  ['adminSignIn-two-factor-not-reported', 'adminSignIn', () => t.adminSignIn('GitHub', LOGIN, new Date('2027-03-01T12:34:00Z'), true)],
  ['mailTest', 'mailTest', () => t.mailTest()],
];

/** Every sample, rendered with the production origins. */
export function renderAppPreviews(): Preview[] {
  const saved = Object.fromEntries(Object.keys(PREVIEW_ORIGINS).map((k) => [k, process.env[k]]));
  Object.assign(process.env, PREVIEW_ORIGINS);
  try {
    return SAMPLES.map(([stem, template, render]) => ({ name: `app-${stem}`, template, ...render() }));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** The files for one preview: `<name>.html` and `<name>.txt` (the subject on the first line, a blank line, the text). */
export const previewFiles = (p: Preview): [file: string, content: string][] => [
  [`${p.name}.html`, p.html],
  [`${p.name}.txt`, `${p.subject}\n\n${p.text}\n`],
];
