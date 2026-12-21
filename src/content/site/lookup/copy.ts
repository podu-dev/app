import type { PodStatus } from '@/components/status-labels';
import { DASH_ORIGIN, REPORT_URL } from '@/content/policies/contacts';
import { RESERVE_DAYS } from '@/lib/pods/constants';
import type { PublicPod } from '@/lib/pods/queries';

/** The text of /lookup above the result (the static site renders the result). Plain strings, exported by `npm run site:content`. */
export const LOOKUP_PAGE = {
  title: 'Look up a pod',
  description: 'Every pod is a public record. See who owns a podu.dev name, where it points and what has changed.',
  eyebrow: 'Look up a pod',
  heading: 'Who owns it, and where does it point?',
  lede: 'Every pod is a public record. Type a name to see its owner, where it points and its history.',
  inputLabel: 'Pod name',
  placeholder: 'name',
  suffix: '.podu.dev',
  submit: 'Look up',
  /** Shown on the static site when JavaScript is off: the lookup runs in the browser. */
  noScript: 'Looking up a pod needs JavaScript. Turn it on and load this page again.',
  /** The line under the field before anything is searched (the static site). */
  help: {
    before: 'Type a name like',
    example: 'alice',
    after: ' to see who owns it and where it points.',
  },
} as const;

/**
 * The words of a lookup result. `href` values take the URL-encoded pod name appended. `chip` maps a pod's public status to the StatusChip status whose word
 * (STATUS_LABELS in src/components/status-labels.ts) is shown. Dates read like `15 Nov 2026` (en-GB, UTC).
 */
export const LOOKUP_RESULT = {
  regionLabel: 'Pod record',
  /** The redesign's words when the lookup gets no usable answer (network failure, a 5xx, or an answer it can't read). */
  unreachable: { title: "The lookup didn't answer.", text: 'Nothing is wrong with the name. Try again in a moment.', retry: 'Try again' },
  /** `empty` and `claim` are the redesign's words; `{name}.podu.dev` in them is the pod address. */
  free: {
    text: 'Nobody has this pod yet.',
    action: 'Claim it',
    href: `${DASH_ORIGIN}/claim?name=`,
    empty: "{name}.podu.dev isn't anyone's pod yet, so there is nothing to show.",
    claim: 'Claim {name}.podu.dev',
  },
  takenDown: 'This pod was taken down for breaking the rules.',
  takenDownLink: { text: 'Read the Acceptable Use Policy', href: '/acceptable-use' },
  settingUp: 'Its DNS records are being set up and should answer within a minute or two.',
  reserved: `This name is claimed. Its owner hasn't pointed it anywhere yet. If it isn't pointed within ${RESERVE_DAYS} days of the claim, it is released.`,
  report: { text: 'Report this pod', href: `${REPORT_URL}?pod=`, hash: '' },
  owner: 'Owner',
  pointsAt: 'Points at',
  otherRecords: 'Other records',
  verification: 'Host verification for this pod',
  verificationNote: 'Values this pod placed in a record shared by all pods, so its host can check the name.',
  lastScan: 'Last safety scan',
  notScanned: 'Not scanned yet',
  clean: 'Clean',
  flagged: 'Flagged',
  records: 'Records',
  history: 'History',
  /** The label of a record's copy button, and what it reads just after copying. */
  copy: { idle: 'Copy', done: 'Copied', failed: "Couldn't copy. The value is selected, so you can copy it yourself." },
  historyColumns: { change: 'Change', by: 'By', when: 'When' },
  actions: { claimed: 'Pod claimed', changed: 'Target changed', 'taken-down': 'Taken down' },
  chip: { reserved: 'reserved', live: 'live', 'setting-up': 'setting-up', 'not-reaching': 'broken', 'taken-down': 'taken-down' },
} as const satisfies {
  actions: Record<PublicPod['history'][number]['action'], string>;
  chip: Record<PublicPod['status'], PodStatus>;
  [key: string]: unknown;
};
