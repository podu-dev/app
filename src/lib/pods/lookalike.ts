const SWAP: Record<string, string> = { '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', i: 'l' };

/**
 * Light folding, used for substring matching and for short (under 5 character) entries: 0→o, 1→l, 3→e, 5→s,
 * rn→m, vv→w, hyphens removed. Cheap and rarely wrong inside longer words.
 */
export function lightNormalise(name: string): string {
  return name
    .replace(/[0135]/g, (c) => SWAP[c])
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/-/g, '');
}

/**
 * Full folding, used for whole-name and hyphen-token equality and the brand+trust combo check: light folding plus
 * 4→a, i/l/1 as one class, and runs of 3 or more of one letter shortened to 2 (gooogle → google, but blomberg stays
 * different from bloomberg). Apply it to BOTH sides of a comparison.
 */
export function normaliseLookalike(name: string): string {
  return name
    .replace(/[013451i]/g, (c) => SWAP[c])
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/-/g, '')
    .replace(/(.)\1{2,}/g, '$1$1');
}

const dedupe = (a: string, b: string): string[] => (a === b || !b ? [a] : [a, b]);
const stripDigits = (s: string) => s.replace(/[0-9]+$/, '');

/** Full forms of a name or token: as typed, and with trailing digits stripped (login1 → login). */
export function lookalikeForms(s: string): string[] {
  const t = stripDigits(s);
  return dedupe(normaliseLookalike(s), t && t !== s ? normaliseLookalike(t) : '');
}

/** Light forms of a name or token, same two variants. */
export function lightForms(s: string): string[] {
  const t = stripDigits(s);
  return dedupe(lightNormalise(s), t && t !== s ? lightNormalise(t) : '');
}
