const SWAP: Record<string, string> = { '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', i: 'l' };

export function lightNormalise(name: string): string {
  return name
    .replace(/[0135]/g, (c) => SWAP[c])
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/-/g, '');
}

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

export function lookalikeForms(s: string): string[] {
  const t = stripDigits(s);
  return dedupe(normaliseLookalike(s), t && t !== s ? normaliseLookalike(t) : '');
}

export function lightForms(s: string): string[] {
  const t = stripDigits(s);
  return dedupe(lightNormalise(s), t && t !== s ? lightNormalise(t) : '');
}
