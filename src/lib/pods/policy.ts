import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from 'obscenity';
import { lightForms, lightNormalise, lookalikeForms, normaliseLookalike } from './lookalike';
import { NAME_MAX_LENGTH } from './constants';
import { REPEAT_RUN } from './taken';
import { RESERVED_LIST } from './reserved-list';
import {
  COMBO_TRUST_WORDS, DEV_COMBO_TRUST_WORDS, FINANCE_BRANDS, GLUED_ONLY_TRUST_WORDS, GLUED_PAIR_WORDS, MESSAGES, PHISHING_TRUST_WORDS, REASONS,
  TECHNICAL_NAMES, UPDATE_TARGETS, type ReservedMatch, type ReservedReason,
} from './reserved';

export type NameVerdict =
  | { kind: 'ok' }
  | { kind: 'request'; message: string }
  | { kind: 'blocked'; message: string }
  | { kind: 'invalid'; message: string };

/** `dev` marks developer brands, which combine only with DEV_COMBO_TRUST_WORDS. Owner 'add' rows are never dev. */
export type ReservedEntry = { reason: ReservedReason; match: ReservedMatch; dev?: boolean };
/** Owner overrides, built from `reserved_names` rows by buildOverrides. */
export type Overrides = { readonly adds: ReadonlyMap<string, ReservedEntry>; readonly allows: ReadonlySet<string> };
export const NO_OVERRIDES: Overrides = { adds: new Map(), allows: new Set() };

export const NAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])$/;
const blocked = (message: string): NameVerdict => ({ kind: 'blocked', message });

/**
 * Builds overrides from `reserved_names` rows. An 'add' row's category comes from its `category` column only; the reason
 * is free text and never read. A row without a known category counts as `platform` (never claimable), so it can only block.
 */
export function buildOverrides(rows: ReadonlyArray<{ name: string; action?: string; reason?: string; category?: string | null; match?: string }>): Overrides {
  if (!rows.length) return NO_OVERRIDES;
  const adds = new Map<string, ReservedEntry>();
  const allows = new Set<string>();
  for (const r of rows) {
    if (r.action === 'allow') {
      allows.add(r.name);
      continue;
    }
    const reason = r.category && (REASONS as readonly string[]).includes(r.category) ? (r.category as ReservedReason) : 'platform';
    const match = r.match === 'exact' || r.match === 'substring' ? r.match : 'token';
    adds.set(r.name, { reason, match });
  }
  return { adds, allows };
}

// English profanity and slurs from the MIT-licensed `obscenity` package. Built once at module load.
const profanity = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });

// Innocent words and phrases that contain a flagged stem (cockpit, cumin, moby-dick, magna-cum-laude). Each one
// excuses only whole hyphen tokens, never part of a longer token: bigdickinson and drink-semen stay blocked.
const INNOCENT: readonly (readonly string[])[] = [
  'cockpit', 'shiitake', 'cumin', 'rapeseed', 'shiite', 'dickinson', 'dickson', 'penistone', 'fagin', 'retardant',
  'wankel', 'pussywillow', 'cum-laude', 'cock-a-doodle', 'tit-for-tat', 'sex-ed', 'sex-pistols', 'moby-dick',
  'dyke-march', 'the-rapist', 'phuket', 'boo-bot', 'boo-box', 'ana-lab', 'can-use', 'push-it',
].map((p) => p.split('-'));
// Single-word innocent terms: a split word that joins back to one (cu-min) is excused too.
const INNOCENT_WORDS: ReadonlySet<string> = new Set(INNOCENT.filter((p) => p.length === 1).map((p) => p[0]));
// Spellings the dataset misses.
const EXTRA_OFFENSIVE = ['phuck', 'phuk', 'fcuk', 'phuq', 'sheeit', 'biatch'];
// Compounds that an innocent phrase never excuses (moby-dick-sucker). Checked on the name with hyphens removed.
const NEVER_EXCUSED = ['dicksuck', 'cocksuck'];

const flagged = (s: string) => profanity.hasMatch(s) || EXTRA_OFFENSIVE.some((w) => s.includes(w));
const flaggedJoin = (s: string) => !INNOCENT_WORDS.has(s) && flagged(s);

// Common two-letter words (and v2-style version tags) are real hyphen tokens, not fragments of a split word:
// they never trigger the pair join (ai-analytics, bash-it, plan-us). Single letters and other pieces still do.
const JOIN_STOPLIST: ReadonlySet<string> = new Set([
  'ai', 'ml', 'js', 'ui', 'ux', 'my', 'is', 'of', 'or', 'up', 'it', 'us', 'an', 'as', 'in', 'at', 'by', 'be', 'me', 'we',
  'hi', 'ok', 'go', 'io', 're', 'db',
]);
const isFragment = (t: string) => t.length <= 2 && !JOIN_STOPLIST.has(t) && !/^v[0-9]$/.test(t);

// Slurs that stay blocked when split anywhere between two tokens (nigg-ers, bitc-hes, retar-ded, sp-ic). A pair
// counts only when the hyphen falls inside the stem and the pair ends with the stem plus at most a plain inflection,
// so ordinary pairs that merely contain the letters (orbit-chat, habit-change, bit-chain) stay claimable.
// Stems under 5 characters must also start the pair (deaf-aging); 'spic' only matches the whole pair (sp-ice).
// Profanity split stems (as-shole, bullsh-it, in-cest, hent-ai) must always start the
// pair, so class-hole, glass-hole and prin-cest stay claimable.
const SLUR_STEMS = ['nigger', 'nigga', 'faggot', 'retard', 'bitch', 'whore', 'fuck', 'cunt', 'fag'];
const START_STEMS: ReadonlySet<string> = new Set(['asshole', 'bullshit', 'dipshit', 'bestiality', 'incest', 'hentai']);
const SPLIT_STEMS = [...SLUR_STEMS, ...START_STEMS];
const SLUR_EXACT: ReadonlySet<string> = new Set(['spic', 'spics']);
const SLUR_SUFFIX = /^(?:s|es|ed|er|ers|ing|z|ez)?$/;
function slurSplit(a: string, b: string): boolean {
  const joined = a + b;
  if (INNOCENT_WORDS.has(joined)) return false;
  if (SLUR_EXACT.has(joined)) return true;
  return SPLIT_STEMS.some((stem) => {
    for (let i = joined.indexOf(stem); i >= 0; i = joined.indexOf(stem, i + 1)) {
      if ((stem.length < 5 || START_STEMS.has(stem)) && i > 0) break;
      if (i < a.length && a.length < i + stem.length && SLUR_SUFFIX.test(joined.slice(i + stem.length))) return true;
    }
    return false;
  });
}

/** Splits tokens into runs, cutting out every token covered by an innocent phrase. */
function unexcusedRuns(tokens: readonly string[]): string[][] {
  const excused = tokens.map(() => false);
  for (const phrase of INNOCENT) {
    for (let i = 0; i + phrase.length <= tokens.length; i++) {
      if (phrase.every((w, j) => tokens[i + j] === w)) phrase.forEach((_, j) => (excused[i + j] = true));
    }
  }
  const runs: string[][] = [[]];
  tokens.forEach((t, i) => (excused[i] ? runs.push([]) : runs[runs.length - 1].push(t)));
  return runs.filter((r) => r.length);
}

function isOffensive(name: string): boolean {
  const tokens = name.split('-');
  if (NEVER_EXCUSED.some((w) => tokens.join('').includes(w))) return true;
  return unexcusedRuns(tokens).some((run) => {
    if (flagged(run.join('-')) || (run.length > 1 && flagged(run.join(' ')))) return true;
    // Split words (cu-nt, ni-gg-er) and letter-spaced names (b-i-a-t-c-h, sh-i-t): check them joined.
    const short = run.every((t) => t.length <= 3);
    const spaced = run.length >= 3 && run.filter((t) => t.length === 1).length / run.length >= 0.6;
    if (run.length > 1 && (short || spaced) && flaggedJoin(run.join(''))) return true;
    // A word split off by a 1-2 character fragment (nigg-er, b-itch, retar-d): check each such neighbouring pair
    // joined. Any neighbouring pair is checked against the split-slur stems (nigg-ers, bitc-hes).
    return run.some((t, i) => {
      if (i + 1 >= run.length) return false;
      const joined = t + run[i + 1];
      return ((isFragment(t) || isFragment(run[i + 1])) && flaggedJoin(joined)) || slurSplit(t, run[i + 1]);
    });
  });
}

// Entries under 5 characters compare with light folding only (deli is not dell); longer ones with full folding.
type Pair = { full: Set<string>; light: Set<string> };
const pair = (): Pair => ({ full: new Set(), light: new Set() });
const addTo = (p: Pair, name: string) => {
  const light = lightNormalise(name);
  if (!light) return;
  if (light.length >= 5) p.full.add(normaliseLookalike(name));
  else p.light.add(light);
};
const hits = (p: Pair, s: string) => lookalikeForms(s).some((f) => p.full.has(f)) || lightForms(s).some((f) => p.light.has(f));

// Brands that a combo can start from: 5+ characters full folded, 4+ characters light folded.
type ComboBrands = { full: Set<string>; light: Set<string> };
type Index = {
  entries: ReadonlyMap<string, ReservedEntry>;
  whole: Pair; // every brand and trust entry
  token: Pair; // match token or substring
  sub: readonly string[]; // light-normalised
  subSet: ReadonlySet<string>;
  brand: Pair; // non-dev brands, any length (for brand token next to trust token)
  devBrand: Pair;
  combo: ComboBrands;
  devCombo: ComboBrands;
};

type TrustWords = { full: readonly string[]; light: readonly string[]; pair: Pair };
const trustWords = (list: readonly string[]): TrustWords => {
  const p = pair();
  list.forEach((w) => addTo(p, w));
  return { full: list.map(normaliseLookalike), light: list.map(lightNormalise), pair: p };
};
const TRUST = trustWords(COMBO_TRUST_WORDS); // hyphen tokens and tokens joined across hyphens
const GLUED_TRUST = trustWords([...COMBO_TRUST_WORDS, ...GLUED_ONLY_TRUST_WORDS]); // inside one token
const DEV_TRUST = trustWords(DEV_COMBO_TRUST_WORDS);
const PHISHING = trustWords(PHISHING_TRUST_WORDS).pair;
const UPDATE = trustWords(['update']).pair;
const UPDATE_TARGET = trustWords(UPDATE_TARGETS).pair;
const FINANCE = trustWords(FINANCE_BRANDS).pair;
const GLUED_ONLY = trustWords(GLUED_ONLY_TRUST_WORDS).pair;
const GLUED_PAIR: ReadonlyMap<string, string> = new Map(GLUED_PAIR_WORDS.map((w) => [normaliseLookalike(w), w]));

// Crypto seed phrases (seed-phrase, myseedphrase, recovery-seed) anywhere, and Outlook Web (App) as whole tokens
// (outlook-web, outlookweb-login, outlook-webapp; outlook-webhooks stays free). Matched on light-folded tokens with trailing digits
// dropped, tokens left empty by that (or by a double hyphen) skipped, and hyphens kept.
const SEED_RE = /seed-?(?:recovery|phrase)|recovery-?seed/;
const OUTLOOK_WEB_RE = /(?:^|-)outlook-?web(?:-?app)?(?:-|$)/;
const phraseForm = (tokens: readonly string[]) =>
  tokens.map((t) => lightNormalise(t.replace(/[0-9]+$/, ''))).filter(Boolean).join('-');

// Look-alike sets. Only brand and trust entries (and owner-added offensive ones) take part.
function buildIndex(entries: ReadonlyMap<string, ReservedEntry>): Index {
  const ix: Index = {
    entries, whole: pair(), token: pair(), sub: [], subSet: new Set(), brand: pair(), devBrand: pair(),
    combo: { full: new Set(), light: new Set() }, devCombo: { full: new Set(), light: new Set() },
  };
  const sub = new Set<string>();
  for (const [name, { reason, match, dev }] of entries) {
    if (reason !== 'brand' && reason !== 'trust' && reason !== 'offensive') continue;
    addTo(ix.whole, name);
    if (match !== 'exact') addTo(ix.token, name);
    if (match === 'substring') sub.add(lightNormalise(name));
    if (reason === 'brand') {
      addTo(dev ? ix.devBrand : ix.brand, name);
      const combo = dev ? ix.devCombo : ix.combo;
      const light = lightNormalise(name);
      if (light.length >= 5) combo.full.add(normaliseLookalike(name));
      if (light.length >= 4) combo.light.add(light);
    }
  }
  const list = [...sub].filter(Boolean);
  return { ...ix, sub: list, subSet: new Set(list) };
}

const BASE_ENTRIES: ReadonlyMap<string, ReservedEntry> = new Map(RESERVED_LIST.map((e) => [e.name, { reason: e.reason, match: e.match, dev: e.dev }]));
const BASE_INDEX = buildIndex(BASE_ENTRIES);
const overrideIndexes = new WeakMap<Overrides, Index>();

// The code list with the owner's 'allow' names removed and 'add' names added. Cached per overrides object.
function indexFor(o: Overrides): Index {
  if (o === NO_OVERRIDES || (!o.adds.size && !o.allows.size)) return BASE_INDEX;
  let ix = overrideIndexes.get(o);
  if (!ix) {
    const merged = new Map(BASE_ENTRIES);
    for (const n of o.allows) if (merged.get(n)?.reason !== 'technical') merged.delete(n);
    for (const [n, e] of o.adds) if (merged.get(n)?.reason !== 'technical') merged.set(n, e);
    ix = buildIndex(merged);
    overrideIndexes.set(o, ix);
  }
  return ix;
}

// A brand plus a trust word glued together in one string (applelogin, ebaysupport, chaseonline, apple-support joined).
function isCombo(str: string, brands: ComboBrands, trust: TrustWords): boolean {
  const probe = (forms: string[], words: readonly string[], set: ReadonlySet<string>) =>
    forms.some((form) =>
      words.some((t) => {
        const at = form.indexOf(t);
        if (at < 0) return false;
        const rest = form.slice(0, at) + form.slice(at + t.length);
        return rest !== '' && set.has(rest);
      }),
    );
  return probe(lookalikeForms(str), trust.full, brands.full) || probe(lightForms(str), trust.light, brands.light);
}

// A brand token next to a trust token (aws-support, ibm-login), at any brand length.
const brandNextToTrust = (a: string, b: string, ix: Index) =>
  (hits(ix.brand, a) && hits(TRUST.pair, b)) || (hits(ix.devBrand, a) && hits(DEV_TRUST.pair, b));

// A token that is two trust words glued (banklogin, accountverify) is blocked exactly when the hyphenated pair is.
function gluedTrustPair(token: string, ix: Index): boolean {
  return lookalikeForms(token).some((form) => {
    for (const [folded, word] of GLUED_PAIR) {
      const rest = form.startsWith(folded) ? GLUED_PAIR.get(form.slice(folded.length)) : undefined;
      if (rest && lookalike(`${word}-${rest}`, ix)) return true;
    }
    return false;
  });
}

function lookalike(name: string, ix: Index): boolean {
  const tokens = name.split('-');
  // Whole-name equality uses the hyphen-stripped, fully folded name, so pay-pal and p-a-y-p-a-l stay blocked.
  if (hits(ix.whole, name)) return true;
  if (tokens.some((t) => hits(ix.token, t))) return true;
  // Substrings never span a hyphen (zone-drive is not onedrive): check each token and the raw name, hyphens kept.
  const light = tokens.map(lightNormalise);
  const raw = light.join('-');
  if (ix.sub.some((b) => raw.includes(b) || light.some((t) => t.includes(b)))) return true;
  // ...but a brand split into whole tokens matches when a run of them joins to it (wells-fargo-alerts, micro-soft-office).
  for (let i = 0; i < light.length; i++) {
    let run = light[i];
    for (let j = i + 1; j < light.length; j++) if (ix.subSet.has((run += light[j]))) return true;
  }
  // Two distinct phishing trust words together (secure-bank, account-recovery) read as a phishing page.
  if (new Set(tokens.filter((t) => hits(PHISHING, t))).size >= 2) return true;
  if (tokens.some((t) => gluedTrustPair(t, ix))) return true;
  const phrases = phraseForm(tokens);
  if (SEED_RE.test(phrases) || OUTLOOK_WEB_RE.test(phrases)) return true;
  const update = tokens.some((t) => hits(UPDATE, t));
  if (update && tokens.some((t) => hits(UPDATE_TARGET, t))) return true;
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (brandNextToTrust(tokens[i], tokens[i + 1], ix) || brandNextToTrust(tokens[i + 1], tokens[i], ix)) return true;
    if (hits(FINANCE, tokens[i]) && hits(GLUED_ONLY, tokens[i + 1])) return true; // chase-online
  }
  const glued = (s: string, trust: TrustWords) => isCombo(s, ix.combo, trust) || isCombo(s, ix.devCombo, DEV_TRUST);
  return tokens.some((t) => glued(t, GLUED_TRUST)) || (tokens.length > 1 && glued(tokens.join(''), TRUST));
}

const NEVER_MESSAGE: Record<Exclude<ReservedReason, 'generic'>, string> = {
  platform: MESSAGES.reserved,
  technical: MESSAGES.reserved,
  trust: MESSAGES.brand,
  brand: MESSAGES.brand,
  country: MESSAGES.notAllowed,
  offensive: MESSAGES.notAllowed,
};

/** Which rule decided a name (Admin › Reserved names explains a block with it). */
export type NameRule = 'format' | 'too-long' | 'repeats' | 'idn' | 'technical' | 'offensive' | 'allowed' | 'listed' | 'lookalike' | 'two-letter' | 'generic' | 'free';
export type NameExplanation = {
  verdict: NameVerdict;
  rule: NameRule;
  /** For 'listed' and 'generic': the list entry, and whether it is in the code list or an owner 'add' row. */
  entry?: { reason: ReservedReason; match: ReservedMatch; source: 'code' | 'override' };
};

/**
 * Pure name policy with the rule that decided. The code list is built in; `overrides` are the owner's rows
 * (add / allow). Rule order is part of the contract. An 'allow' lifts the list, look-alike, pattern and request rules
 * for that exact name, but never format, IDN, offensive or any technical (TECHNICAL_NAMES or technical-reason list
 * entry) block.
 */
export function explainName(name: string, overrides: Overrides = NO_OVERRIDES): NameExplanation {
  if (!NAME_RE.test(name)) return { verdict: { kind: 'invalid', message: MESSAGES.format }, rule: 'format' };
  if (name.length > NAME_MAX_LENGTH) return { verdict: { kind: 'invalid', message: MESSAGES.tooLong }, rule: 'too-long' };
  if (REPEAT_RUN.test(name)) return { verdict: { kind: 'invalid', message: MESSAGES.repeats }, rule: 'repeats' };
  if (name.startsWith('xn--') || name.slice(2, 4) === '--') return { verdict: blocked(MESSAGES.notAllowed), rule: 'idn' };
  if (TECHNICAL_NAMES.has(name)) return { verdict: blocked(MESSAGES.reserved), rule: 'technical' };
  if (isOffensive(name)) return { verdict: blocked(MESSAGES.notAllowed), rule: 'offensive' };
  const ix = indexFor(overrides);
  // Owner 'allow' rows lift list blocks only. Approving a user's request must create that pod directly,
  // never by inserting an 'allow' row: an allow opens the name to every account, not just the requester.
  if (overrides.allows.has(name) && !overrides.adds.has(name) && BASE_ENTRIES.get(name)?.reason !== 'technical') return { verdict: { kind: 'ok' }, rule: 'allowed' };
  const hit = ix.entries.get(name);
  const entry = hit && { reason: hit.reason, match: hit.match, source: overrides.adds.has(name) && BASE_ENTRIES.get(name)?.reason !== 'technical' ? ('override' as const) : ('code' as const) };
  if (entry && entry.reason !== 'generic') {
    return { verdict: blocked(NEVER_MESSAGE[entry.reason]), rule: entry.reason === 'technical' ? 'technical' : 'listed', entry };
  }
  if (lookalike(name, ix)) return { verdict: blocked(MESSAGES.brand), rule: 'lookalike' };
  if (name.length === 2) return { verdict: { kind: 'request', message: MESSAGES.twoLetter }, rule: 'two-letter' };
  if (entry) return { verdict: { kind: 'request', message: MESSAGES.generic }, rule: 'generic', entry };
  return { verdict: { kind: 'ok' }, rule: 'free' };
}

/** Pure name policy: explainName's verdict. */
export function classifyName(name: string, overrides: Overrides = NO_OVERRIDES): NameVerdict {
  return explainName(name, overrides).verdict;
}

/**
 * Why an owner 'allow' row for `name` would have no effect, or null when it can lift a block. The same rules
 * classifyName applies: an allow never lifts format, IDN, technical (TECHNICAL_NAMES or a technical-reason list
 * entry) or offensive blocks. Admin › Reserved refuses such rows instead of storing a dead override.
 */
export function allowRefusal(name: string): string | null {
  if (!NAME_RE.test(name)) return MESSAGES.format;
  if (name.startsWith('xn--') || name.slice(2, 4) === '--') return 'Names like this can never be allowed.';
  if (TECHNICAL_NAMES.has(name) || BASE_ENTRIES.get(name)?.reason === 'technical') return 'Technical names can never be allowed.';
  if (isOffensive(name)) return 'Offensive names can never be allowed.';
  return null;
}
