import { DASH_ORIGIN } from '@/content/policies/contacts';
import { POINT_RULE } from '@/content/policies/reserve';
import { LIMITS } from '@/lib/pods/constants';

/**
 * The words of the home page name checker. Plain data, exported by `npm run site:content` for the static site's
 * checker; the dashboard's claim form shares networkError. Result sentences read: `before` + the pod address + `after`.
 * `href` values take the URL-encoded name appended. In strings with `{name}`, it stands for the checked name, so
 * `{name}.podu.dev` is the pod address. The redesign's states (checking, unreachable, the free record preview, the
 * request / reserved / invalid titles) are exported for the static site.
 */
export const CHECKER = {
  formLabel: 'Check a name',
  label: 'Check if a name is free',
  placeholder: 'yourname',
  suffix: '.podu.dev',
  maxLength: 63,
  submit: 'Check',
  hint: `Lowercase letters, numbers and hyphens. Up to ${LIMITS.podsPerUser} pods per person (${LIMITS.earlyAccessPods} during early access).`,
  /** Milliseconds after the last keystroke before the name is checked. */
  debounceMs: 400,
  /** Shown when the check fails and the response carries no `error` text. */
  networkError: "We couldn’t check that right now. Try again.",
  /** While the check runs. */
  checking: 'Checking {name}.podu.dev…',
  /** When the check can't be reached at all (network failure, or no answer the checker understands). */
  unreachable: { title: "The name check didn’t answer.", text: 'Nothing is wrong with the name. Try again in a moment.', retry: 'Try again' },
  free: {
    after: ' is free.',
    action: 'Claim it',
    href: `${DASH_ORIGIN}/claim?name=`,
    sub: `Sign in with GitHub or GitLab and it’s yours at once. ${POINT_RULE}`,
    claim: 'Claim {name}.podu.dev',
    /** A preview of the usual record (a pod on your own server gets A records instead). */
    record: { label: "The record we’ll create", type: 'CNAME', value: 'the address your host gives you' },
  },
  taken: {
    strong: 'Taken.',
    after: ' already belongs to someone.',
    action: 'See this pod',
    href: '/lookup?name=',
    hint: 'Try a variation, like {name}-dev or {name}app.',
    lookup: 'See who owns it',
  },
  /** Words from the claim page's "Ask for this name" intro. */
  request: {
    action: 'Ask for it',
    href: `${DASH_ORIGIN}/claim?name=`,
    title: 'This name is available on request.',
    text: "Tell us what it’s for. A person reads every request, and we email you the decision.",
  },
  /** Shown above the API's message, which says why. */
  reserved: { title: "This name can’t be claimed.", why: { text: 'Why names are refused', href: '/faq#refused' } },
  /**
   * The name check calls exactly two shapes of typed name invalid (input is already [a-z0-9-], at most maxLength):
   * one character (`short`) and a hyphen at the start or end (`hyphen`). Anything else invalid shows the API's message.
   */
  invalid: {
    short: { title: 'One character is too short.', text: 'Pod names need at least two characters. Most two-character names are available on request.' },
    hyphen: { title: "Names can’t start or end with a hyphen.", text: 'Move the hyphen inside the name, like my-app.' },
  },
} as const;
