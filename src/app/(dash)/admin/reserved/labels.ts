import type { BadgeTone } from '@/components/ui/badge';
import type { NameRule, NameVerdict } from '@/lib/pods/policy';
import { NAME_MAX_LENGTH, NAME_MAX_REPEAT } from '@/lib/pods/constants';
import type { ReservedMatch } from '@/lib/pods/reserved';

/** Category words for the reserved-name reasons (src/lib/pods/reserved.ts). */
export const CATEGORY_LABEL: Record<string, string> = {
  platform: 'Platform',
  brand: 'Brand',
  trust: 'Trust word',
  country: 'Country',
  offensive: 'Offensive',
  generic: 'On request',
  technical: 'Technical',
};

export const MATCH_LABEL: Record<ReservedMatch, string> = { exact: 'Exact name', token: 'Hyphen part too', substring: 'Anywhere' };

export const VERDICT: Record<NameVerdict['kind'], { word: string; tone: BadgeTone }> = {
  ok: { word: 'Free', tone: 'ok' },
  request: { word: 'On request', tone: 'info' },
  blocked: { word: 'Blocked', tone: 'bad' },
  invalid: { word: 'Not a valid name', tone: 'warn' },
};

/** Why, in an admin's words, for each rule of the name policy (explainName). */
export const RULE_TEXT: Record<Exclude<NameRule, 'listed' | 'generic'>, string> = {
  format: 'It isn’t a valid pod name: 2 to 63 lowercase letters, numbers or hyphens, no hyphen at either end.',
  'too-long': `Longer than ${NAME_MAX_LENGTH} characters. New pods can’t use it (pods claimed before the limit keep their names).`,
  repeats: `One character ${NAME_MAX_REPEAT} or more times in a row (keyboard mash). New pods can’t use it.`,
  idn: 'Punycode names, and names with two hyphens in the third and fourth place, are never allowed.',
  technical: 'A technical name (DNS, mail, or Podu’s own like www and dash). Never claimable, and it can’t be allowed.',
  offensive: 'It matches the offensive word list. Never claimable, and it can’t be allowed.',
  allowed: 'Your Allow override lifts the built-in block, so anyone can claim it.',
  lookalike: 'It looks like a reserved brand or a login page (a look-alike spelling, or a brand with a word like login).',
  'two-letter': 'Two-letter names are on request: people ask for them and you decide in Requests.',
  free: 'No rule blocks it. Anyone can claim it.',
};
