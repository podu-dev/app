import { DASH_ORIGIN } from '@/content/policies/contacts';
import { POINT_RULE } from '@/content/policies/reserve';
import { LIMITS } from '@/lib/pods/constants';

export const CHECKER = {
  formLabel: 'Check a name',
  label: 'Check if a name is free',
  placeholder: 'yourname',
  suffix: '.podu.dev',
  maxLength: 63,
  submit: 'Check',
  hint: `Lowercase letters, numbers and hyphens. Up to ${LIMITS.podsPerUser} pods per person (${LIMITS.earlyAccessPods} during early access).`,
  debounceMs: 400,
  networkError: "We couldn’t check that right now. Try again.",
  checking: 'Checking {name}.podu.dev…',
  unreachable: { title: "The name check didn’t answer.", text: 'Nothing is wrong with the name. Try again in a moment.', retry: 'Try again' },
  free: {
    after: ' is free.',
    action: 'Claim it',
    href: `${DASH_ORIGIN}/claim?name=`,
    sub: `Sign in with GitHub or GitLab and it’s yours at once. ${POINT_RULE}`,
    claim: 'Claim {name}.podu.dev',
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
  request: {
    action: 'Ask for it',
    href: `${DASH_ORIGIN}/claim?name=`,
    title: 'This name is available on request.',
    text: "Tell us what it’s for. A person reads every request, and we email you the decision.",
  },
  reserved: { title: "This name can’t be claimed.", why: { text: 'Why names are refused', href: '/faq#refused' } },
  invalid: {
    short: { title: 'One character is too short.', text: 'Pod names need at least two characters. Most two-character names are available on request.' },
    hyphen: { title: "Names can’t start or end with a hyphen.", text: 'Move the hyphen inside the name, like my-app.' },
  },
} as const;
