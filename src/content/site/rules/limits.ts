import { LIMITS, RESERVE_DAYS } from '@/lib/pods/constants';
import { MAX_AT_TXT, MAX_A_RECORDS, MAX_DKIM, MAX_TXT_NAMES, TXT_SET_CHARS_MAX } from '@/lib/pods/records';
import { SHARED_TXT_CHANGES_PER_HOUR, SHARED_TXT_PER_POD, SHARED_TXT_TTL_DAYS } from '@/lib/pods/shared-presets';
import { MAX_MX_RECORDS, NS_MAX, NS_MIN, TXT_VALUE_MAX } from '@/lib/pods/validate';
import { MAX_OPEN_NAME_REQUESTS, REQUEST_REASON_MAX, REQUEST_REASON_MIN } from '@/lib/requests/constants';
import { PROVIDER_MAX, PROVIDER_MIN } from '@/lib/requests/mx-rules';

/**
 * The limits table on /rules. Every number comes from the constant the code enforces, so the table can't drift from
 * the code. Text uses the policy markup: [text](url) is a link.
 */
export type LimitRow = { what: string; limit: string };

export const LIMIT_ROWS: readonly LimitRow[] = [
  { what: 'Pods per person', limit: `${LIMITS.podsPerUser} by default (${LIMITS.earlyAccessPods} during early access), however many ways you sign in. We can set a personal limit for an account.` },
  { what: 'Sign-in account age', limit: `At least ${LIMITS.minAccountAgeDays} days old, on GitHub or GitLab.` },
  { what: 'Pod changes', limit: `${LIMITS.changesPerHour} per hour: claims, edits and deletes together.` },
  { what: 'Time to point a new pod', limit: `${RESERVE_DAYS} days from the claim. A pod not pointed by then is released, and anyone can claim the name.` },
  { what: 'Pointing at a host (CNAME)', limit: 'One host name. A CNAME is the only record on its name.' },
  { what: 'Pointing at your server (A)', limit: `One or ${MAX_A_RECORDS} public IPv4 addresses. No IPv6.` },
  { what: 'TXT on the pod name', limit: `Up to ${MAX_AT_TXT} values, on pods that point at your own server (A records) only.` },
  {
    what: 'TXT names',
    limit: `Up to ${MAX_TXT_NAMES} per pod. Each is one name that starts with an underscore, like _atproto. Pick what a record is for and Podu sets the name, or pick Custom TXT record and type it yourself. Names Podu uses, like _vercel and _psl, can’t be added. _dmarc and DKIM names come only through email authentication.`,
  },
  { what: 'TXT values', limit: `Up to ${TXT_VALUE_MAX} printable ASCII characters each, and ${TXT_SET_CHARS_MAX} characters for all values on one name.` },
  {
    what: 'Email authentication',
    limit: `SPF, DMARC and up to ${MAX_DKIM} DKIM selectors from a fixed list, only while the pod has approved email (MX). The same goes for mail names like _mta-sts. SPF goes on the pod name only. Removing email removes them.`,
  },
  {
    what: 'Vercel verification',
    limit: `Up to ${SHARED_TXT_PER_POD} values per pod at _vercel.podu.dev, removed after ${SHARED_TXT_TTL_DAYS} days. Up to ${SHARED_TXT_CHANGES_PER_HOUR} changes per hour.`,
  },
  { what: 'Other names', limit: 'No other sub-names and no wildcards: www, mail or * under your pod can’t be added.' },
  { what: 'Email (MX)', limit: `Up to ${MAX_MX_RECORDS} mail servers, on request, on pods with A records only.` },
  { what: 'Own nameservers (NS)', limit: `${NS_MIN} to ${NS_MAX} nameservers, on request. They replace all other records.` },
  { what: 'Request reason', limit: `${REQUEST_REASON_MIN} to ${REQUEST_REASON_MAX} characters.` },
  { what: 'Email provider name', limit: `${PROVIDER_MIN} to ${PROVIDER_MAX} characters, on an email request.` },
  { what: 'Open requests', limit: `One per pod at a time, and up to ${MAX_OPEN_NAME_REQUESTS} open name requests per account.` },
];

/** Every number the table may show: the constants above. A test checks no other number slips in. */
export const LIMIT_NUMBERS: readonly number[] = [
  LIMITS.podsPerUser,
  LIMITS.earlyAccessPods,
  LIMITS.minAccountAgeDays,
  LIMITS.changesPerHour,
  RESERVE_DAYS,
  MAX_A_RECORDS,
  MAX_TXT_NAMES,
  TXT_VALUE_MAX,
  MAX_AT_TXT,
  TXT_SET_CHARS_MAX,
  MAX_DKIM,
  SHARED_TXT_PER_POD,
  SHARED_TXT_TTL_DAYS,
  SHARED_TXT_CHANGES_PER_HOUR,
  MAX_MX_RECORDS,
  NS_MIN,
  NS_MAX,
  REQUEST_REASON_MIN,
  REQUEST_REASON_MAX,
  PROVIDER_MIN,
  PROVIDER_MAX,
  MAX_OPEN_NAME_REQUESTS,
];

/** What a person checks on an NS or email request. Same markup as above. */
export type RequestChecklist = { id: 'ns' | 'mx'; title: string; accepted: readonly string[]; refused: readonly string[]; after: string };

export const REQUEST_CHECKLISTS: readonly RequestChecklist[] = [
  {
    id: 'ns',
    title: 'Own nameservers (NS)',
    accepted: [
      'You own the pod, and it is not taken down or being deleted.',
      `${NS_MIN} to ${NS_MAX} different nameservers, each a host name that resolves, none at or under podu.dev.`,
      `A reason of ${REQUEST_REASON_MIN} to ${REQUEST_REASON_MAX} characters: a short note on what the pod is for, which helps the reviewer.`,
      'One open request per pod. A pod that already has its own nameservers can ask for different ones.',
    ],
    refused: [
      'Nameservers that do not resolve, are IP addresses, or sit at or under podu.dev. These are refused as you send the request.',
      'A banned account, or a pod that is taken down.',
      'A pod name tied to a well-known brand or trademark (for example Microsoft, Google or GitHub). A person checks this by hand.',
    ],
    after:
      'Once approved, it stays while you keep the pod, unless the pod is taken down under the [Acceptable Use Policy](/acceptable-use). NS replaces all other records on the pod and you answer for everything under it. Switch back to normal records any time under Point it on the pod’s page, unless the pod is taken down or being deleted. Different nameservers need a new request. See the [own nameservers guide](/guides/nameservers).',
  },
  {
    id: 'mx',
    title: 'Email (MX)',
    accepted: [
      'You own the pod, it points at your own server with A records, and it is not taken down or being deleted.',
      `Up to ${MAX_MX_RECORDS} different mail servers, each a host name (not an IP address) outside podu.dev, with a priority.`,
      `The name of your email provider (${PROVIDER_MIN} to ${PROVIDER_MAX} characters) and a reason of ${REQUEST_REASON_MIN} to ${REQUEST_REASON_MAX} characters: a short note on what the mail is for, which helps the reviewer.`,
      'One open request per pod. A pod that already has email can ask for different mail servers.',
    ],
    refused: [
      'A pod that uses a CNAME. DNS does not allow MX next to a CNAME, so point the pod at A records first.',
      'Mail servers that are IP addresses or podu.dev names. These are refused as you send the request.',
      'A banned account, or a pod that is taken down.',
      'A pod name tied to a well-known brand or trademark (for example Microsoft, Google or GitHub). A person checks this by hand.',
    ],
    after:
      'Once approved, it stays while you keep the pod, unless the pod is taken down under the [Acceptable Use Policy](/acceptable-use). The MX records sit next to the pod’s A records, and you can add SPF, DMARC and DKIM records for them. You can remove them yourself in My Pods at any time, unless the pod is taken down or being deleted, and that needs no approval. Removing email also removes its SPF, DMARC and DKIM records, and mail names like _mta-sts. Send-only mail services (like Amazon SES) need these records too, so request email first even if you only send mail. Amazon SES’s Easy DKIM isn’t supported, because its selectors are random: use BYODKIM with a selector from the list. See the [ImprovMX guide](/guides/improvmx).',
  },
];

/** Who decides, shown once above both checklists. */
export const REQUEST_REVIEW =
  'A person at Podu checks every request by hand. Requests are approved unless the pod name is tied to a well-known brand or trademark. Your pod keeps its records while you wait, and we email you the decision, with a note when there is one.';
