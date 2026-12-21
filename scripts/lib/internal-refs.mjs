/**
 * Patterns for internal references that must not appear in the published source. The guard test and the publish
 * script both use this list. Comments, test names and file names say what the code does and why, never who decided
 * it, when, or in which internal document. Each pattern names one kind of internal reference.
 */
const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';

/** @type {ReadonlyArray<[string, RegExp]>} */
export const PATTERNS = [
  ['decision by date', new RegExp(`\\b[Oo]wner(?:'s)?(?: decisions?| reviews?| rulings?)?[ ,]+(?:20\\d\\d-\\d\\d-\\d\\d|\\d{1,2} ${MONTH})`)],
  ['owner decision', /\b[Oo]wner (?:decisions?|reviews?|rulings?)\b|(?<!\w)\([Oo]wner(?:\)|\s*$)|^\s*(?:\*|\/\/)\s*20\d\d-\d\d-\d\d\)/],
  ['numbered decision', /\b[Dd]ecisions? \d+\b/],
  ['ledger', /(?<![\w-])[Ll]edger(?![\w-])/],
  ['spec section', /\b[Ss]pec (?:P\d|§|\d+\.\d|section)|\bP\d §|(?<!RFC \d{1,5} )§|\b[Tt]he spec\b/],
  ['plan reference', /\b[Pp]lan (?:[Tt]ask|[Pp]hase|20\d\d)|\b[Pp]hase \d|\bTask \d+[a-z]?\b|\bPlan \d\b|\bbase [0-9a-f]{7,40}\b|\bplan "[A-Z]|\b[Tt]he plan['’]s\b|\b(?:contract|plan|spec|design) 20\d\d-\d\d-\d\d/],
  ['design file', /\.dc\.html|\bdesign r\d\b|\br2 (?:layout|design|order|restyle|canvas|error|polish|review)\b|\(r2\)|\br2:|\bR2 (?:review|polish)\b|\bR2-\d+/],
  ['design canvas', /\bfrom the canvas\b|\bthe canvas's\b|\br2 canvas\b/],
  ['agent name', /\b(?:SENTINEL|FORGE|ATLAS)\b/],
  [
    'review label',
    /\((?:[LMHRC]\d{1,2})(?:[,/ ]+[LMHRC]\d{1,2})*\)|\b[LMHRC]\d{1,2}(?::| fix)|\b(?:review|fix|round|item|audit)\b[^\n'"%=]{0,20}\b[LMHRC]\d{1,2}\b|\b[Ff]ix (?:round|batch) \d|\b[Rr]eview fix\b|\(round \d+\)|\breview findings\b|\b[Ss]ecurity audit 20/,
  ],
  ['empty comment', /^\s*\/\*\*?\s*\*\/\s*$/],
  ['internal path', /(?<![\w./-])docs\/|(?<![\w.@/-])\/home\/|\.superpowers|bg-tasks|NEXT-SESSION|(?<![\w-])\.claude\/|(?<![\w./@-])brand\/[\w.-]+\.(?:json|md|svg|png)/],
];

/** A file name that carries an agent or design-round name. */
export const INTERNAL_FILE_NAME = /(?:^|[/._-])(?:sentinel|forge|atlas|r2)(?:[/._-]|$)/i;

/**
 * Files the line scan skips: this list itself, the test that holds the sample strings, the publish script test
 * (its fixture repo has the internal folders the script must leave out), generated migrations, the lock file and
 * binary assets.
 */
const SKIPPED = new Set(['scripts/lib/internal-refs.mjs', 'tests/hygiene/internal-refs.test.ts', 'tests/scripts/publish-public.test.ts', 'package-lock.json']);

/** @param {string} path */
export const skipLineScan = (path) =>
  SKIPPED.has(path) || path.startsWith('drizzle/') || /\.(png|jpe?g|gif|ico|webp|woff2?|ttf|otf)$/i.test(path);

/**
 * Lines that name the internal folders on purpose (the publish script's exclude list) end with this marker. Only
 * the files listed here may use it.
 */
export const LINE_MARKER = 'internal-refs: exclude list';
const MARKER_FILES = new Set(['scripts/publish-public.mjs']);

/**
 * Every internal reference in one file, as `{ line, kind }` (line 0 means the file name).
 * @param {string} path
 * @param {string} text
 * @returns {{ line: number, kind: string }[]}
 */
export function scanInternalRefs(path, text) {
  /** @type {{ line: number, kind: string }[]} */
  const out = [];
  if (INTERNAL_FILE_NAME.test(path)) out.push({ line: 0, kind: 'agent name in the file name' });
  if (skipLineScan(path) || text.includes('\0')) return out;
  const markerAllowed = MARKER_FILES.has(path);
  text.split('\n').forEach((line, i) => {
    if (markerAllowed && line.trimEnd().endsWith(LINE_MARKER)) return;
    for (const [kind, re] of PATTERNS) if (re.test(line)) out.push({ line: i + 1, kind });
  });
  return out;
}
