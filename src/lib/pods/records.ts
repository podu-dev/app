import ipaddr from 'ipaddr.js';
import {
  canonicalHost,
  IPV4_ONLY,
  looksIpv6,
  validateHostname,
  validateMx,
  validateNameservers,
  validatePublicIp,
  validateTxtValue,
  type MxEntry,
  type Result,
} from './validate';
import { DKIM_MSG, DMARC_MSG, EMAIL_AUTH_NEEDS_MX, isDkimKey, isDmarc, isEmailTxtValue, isSpf, MAIL_POLICY_LABELS, TXT_LABEL_RE } from './txt-values';
import {
  AT_LABEL,
  emailValueProblem,
  GHPAGES_NEEDS_GITHUB,
  isDkimSelector,
  NAME_ONLY_CUSTOM,
  parseCustomName,
  parseCustomValue,
  PICK_PRESET,
  PICK_SELECTOR,
  PODU_NAME,
  PODU_TXT_LABELS,
  SELECTOR_ONLY_DKIM,
  txtPreset,
  type DkimSelector,
  type TxtPreset,
  type TxtPresetId,
} from './txt-presets';

export type { MxEntry } from './validate';
export { EMAIL_AUTH_NEEDS_MX, isDkimKey, isSpf, TXT_LABEL_MAX, TXT_LABEL_RE } from './txt-values';
export type { DkimSelector, TxtPresetId } from './txt-presets';
/**
 * The hosts a pod can point at, stored on the pod and shown in My Pods. Every id except `server` creates a CNAME;
 * `server` creates A records. `other` is any CNAME target no known host owns. The API takes any of them but only uses
 * it to tell A from CNAME: the stored host comes from the target (pointHost in ./recognise-host.ts). `ns` is set only
 * by an approved request.
 */
export const TARGET_HOST_IDS = ['vercel', 'netlify', 'ghpages', 'render', 'cfpages', 'railway', 'flyio', 'codeberg', 'hashnode', 'surge', 'azureswa', 'heroku', 'digitalocean', 'gitlab', 'other', 'server'] as const;
export type Host = (typeof TARGET_HOST_IDS)[number] | 'ns';
/**
 * IPv4 only: no IPv6 record type. MX and TXT sit on "@" next to A only. Sub-names hold
 * TXT, except `<selector>._domainkey`, which holds one TXT key or one CNAME.
 */
export type RecordTypes = { CNAME?: string; A?: string[]; MX?: MxEntry[]; TXT?: string[]; NS?: string[] };
export type PodRecords = Record<string, RecordTypes>;
/**
 * One TXT record as a user adds it: what it is for (a preset) and the value. The preset sets the record name; a DKIM key
 * also names its selector from DKIM_SELECTORS. Only the `custom` preset takes a typed `name` (`@` or one `_x` label,
 * see parseCustomName), and it needs one.
 */
export type TxtEntry = { preset: TxtPresetId; value: string; selector?: DkimSelector; name?: string };
/** A DKIM key published as a CNAME (Microsoft 365, Amazon SES), on a selector from DKIM_SELECTORS. */
export type DkimCnameEntry = { selector: DkimSelector; target: string };
/**
 * What the server knows when it turns presets into record names: the user's GitHub login (GitHub Pages names its record
 * after it; '' when no GitHub account is linked) and the pod.
 */
export type TxtContext = { login: string; podName: string };
/**
 * The claim / PATCH target. `target` is one host name for a CNAME host, or for `server` one or two IPv4 addresses
 * separated by a comma and/or spaces. `txt` is the pod's TXT list as presets. `dkimCname` adds DKIM keys published as a
 * CNAME. `mx` (server only) is the pod's MX list for buildRecords; omitted or [] means none. Users never send MX entries
 * themselves: see resolveEditMx.
 */
export type ClaimTarget = {
  host: Exclude<Host, 'ns'>;
  target: string;
  txt?: TxtEntry[];
  dkimCname?: DkimCnameEntry[];
  mx?: MxEntry[];
};
/**
 * A PATCH body: a ClaimTarget, or for a reserved (not yet pointed) pod the same without `host` and `target`, which
 * keeps it reserved and only sets its `_x` TXT records (verification before pointing).
 */
export type PodEdit = Omit<ClaimTarget, 'host' | 'target'> & Partial<Pick<ClaimTarget, 'host' | 'target'>>;
/** True when the edit points the pod (both host and target given). */
export const isPointing = (e: PodEdit): e is ClaimTarget => e.host !== undefined && e.target !== undefined;
/** One DNS record set. MX values use the zone-file form "<priority> <host>". */
export type RecordSet = { relativeName: string; type: 'CNAME' | 'A' | 'MX' | 'TXT' | 'NS'; values: string[] };

/** At most this many TXT names on a pod (`_x` names, mail-policy names included; `_dmarc` and DKIM names are counted apart). */
export const MAX_TXT_NAMES = 5;
/**
 * The TXT values at one name (the pod name included) total at most this many characters. Azure DNS allows 4,096
 * characters per TXT record set across all its records (https://learn.microsoft.com/en-us/azure/dns/dns-zones-records);
 * a margin is kept.
 */
export const TXT_SET_CHARS_MAX = 4000;
/** At most this many TXT values on the pod name ("@"), on A-record pods only. */
export const MAX_AT_TXT = 5;
/** At most this many DKIM selectors on a pod. */
export const MAX_DKIM = 3;
/** A DKIM key name on a pod: exactly `<selector>._domainkey`. */
export const DKIM_LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\._domainkey$/;
export const DMARC_LABEL = '_dmarc';
/** A pod on its own server has 1 to this many IPv4 (A) addresses. */
export const MAX_A_RECORDS = 2;
const HOST_MSG = 'Enter the host name in lowercase without a trailing dot.';
const MX_NEEDS_A = 'MX records can only sit next to A records, not a CNAME.';
const TXT_NAME_MSG = 'TXT names must start with an underscore, like _atproto.';
/** TXT on the pod name: A-record pods only. */
export const TXT_AT_NEEDS_A = "TXT on the pod name needs A records; a CNAME can't have other records beside it.";
/** A reserved pod has nothing on its own name until it is pointed. */
export const TXT_AT_NEEDS_POINT = 'TXT on the pod name needs A records. Point the pod at your server first.';
const DKIM_NAME_MSG = 'DKIM records go on <selector>._domainkey, like s1._domainkey.';
const fail = (error: string) => ({ ok: false as const, error });

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isMxArr = (v: unknown): v is MxEntry[] =>
  Array.isArray(v) &&
  v.every((m) => isPlain(m) && Object.keys(m).length === 2 && typeof m.priority === 'number' && typeof m.host === 'string');
const AT_KEYS = ['CNAME', 'A', 'MX', 'NS', 'TXT'];

type SubKind = 'txt' | 'dmarc' | 'dkim';
/** What a sub-name is: a general `_x` TXT name, `_dmarc`, a DKIM key name, or nothing Podu accepts (null). */
function subKind(k: string): SubKind | null {
  if (k === DMARC_LABEL) return 'dmarc';
  if (DKIM_LABEL_RE.test(k)) return 'dkim';
  if (k === '_domainkey') return null;
  return TXT_LABEL_RE.test(k) ? 'txt' : null;
}
const isEmailAuthName = (k: string): boolean => k === DMARC_LABEL || DKIM_LABEL_RE.test(k);

function validateTxtList(list: string[]): Result {
  for (const v of list) {
    const t = validateTxtValue(v);
    if (!t.ok) return t;
  }
  const total = list.reduce((n, v) => n + v.length, 0);
  return total > TXT_SET_CHARS_MAX ? fail(`The TXT values on one name can total at most ${TXT_SET_CHARS_MAX} characters.`) : { ok: true };
}

/** The pod name's TXT values: 1 to MAX_AT_TXT, at most one SPF record (RFC 7208 §4.5: more than one is an error). */
function validateAtTxt(list: string[]): Result {
  if (list.length < 1 || list.length > MAX_AT_TXT) return fail(`Use 1 to ${MAX_AT_TXT} TXT values on the pod name.`);
  const t = validateTxtList(list);
  if (!t.ok) return t;
  return list.filter(isSpf).length > 1 ? fail('Only one SPF record (v=spf1) is allowed on the pod name.') : { ok: true };
}

/** One email-auth or general sub-name, already known to have only its allowed record types. */
function validateSub(kind: SubKind, set: RecordTypes): Result {
  if (kind === 'txt') {
    if (!set.TXT?.length) return fail('Only TXT records are allowed on sub-names.');
    return validateTxtList(set.TXT);
  }
  if (kind === 'dmarc') {
    if (set.TXT?.length !== 1) return fail(DMARC_MSG);
    const t = validateTxtValue(set.TXT[0]);
    if (!t.ok) return t;
    return isDmarc(set.TXT[0]) ? { ok: true } : fail(DMARC_MSG);
  }
  // DKIM: exactly one of a TXT key or a CNAME to a host outside podu.dev.
  if ((set.CNAME !== undefined) === (set.TXT !== undefined)) return fail(DKIM_MSG);
  if (set.CNAME !== undefined) return set.CNAME !== canonicalHost(set.CNAME) ? fail(HOST_MSG) : validateHostname(set.CNAME, { underscoreLabels: true });
  if (set.TXT?.length !== 1) return fail(DKIM_MSG);
  const t = validateTxtValue(set.TXT[0]);
  if (!t.ok) return t;
  return isDkimKey(set.TXT[0]) ? { ok: true } : fail(DKIM_MSG);
}

/** The addresses or host names in a target: split on commas and whitespace, canonical form. */
export const splitTargets = (target: string): string[] => target.split(/[\s,]+/).filter(Boolean).map(canonicalHost);

/** A priority typed into a form: digits only, else NaN (so validation reports it). */
export const parseMxPriority = (v: string): number => (/^\d{1,6}$/.test(v.trim()) ? Number(v.trim()) : NaN);

/** An MX entry as one record value, "10 mail.example.com". */
export const mxValue = (m: MxEntry) => `${m.priority} ${m.host}`;

function validateA(list: string[]): Result {
  if (list.length < 1 || list.length > MAX_A_RECORDS) return fail(`Use 1 or ${MAX_A_RECORDS} IPv4 addresses.`);
  for (const ip of list) {
    const v = validatePublicIp(ip);
    if (!v.ok) return v;
  }
  return new Set(list).size === list.length ? { ok: true } : fail('Each IP address must be different.');
}

/**
 * Single gate for any records written to the DB or DNS. Strict: never throws, canonical forms only. `unpointed`: the
 * records of a reserved pod, which has nothing on "@" (only `_x` TXT names; email records need MX, which needs A).
 */
export function validateRecords(input: PodRecords, opts: { allowNs?: boolean; unpointed?: boolean } = {}): Result {
  const r: unknown = input;
  if (!isPlain(r)) return fail('Invalid records.');
  if (opts.unpointed) {
    if (Object.hasOwn(r, '@')) return fail(TXT_AT_NEEDS_POINT);
  } else if (!Object.hasOwn(r, '@')) return fail('A pod needs a record for its own name.');
  const subs = Object.keys(r).filter((k) => k !== '@');
  for (const k of Object.keys(r)) {
    const set = r[k];
    if (!isPlain(set)) return fail('Invalid records.');
    const allowed = k === '@' ? AT_KEYS : subKind(k) === 'dkim' ? ['TXT', 'CNAME'] : ['TXT'];
    if (Object.keys(set).some((t) => !allowed.includes(t))) return fail('Unsupported record type.');
    if (set.CNAME !== undefined && typeof set.CNAME !== 'string') return fail('Invalid records.');
    for (const t of ['A', 'NS', 'TXT']) if (set[t] !== undefined && !isStrArr(set[t])) return fail('Invalid records.');
    if (set.MX !== undefined && !isMxArr(set.MX)) return fail('Invalid records.');
  }
  if (opts.unpointed) return validateSubs(r, {});
  const at = r['@'] as RecordTypes;
  if (at.NS) {
    if (!opts.allowNs) return fail('Own nameservers are available on request from My Pods.');
    if (subs.length || at.CNAME !== undefined || at.A || at.MX || at.TXT) return fail('Nameservers replace all other records on a pod.');
    if (at.NS.some((h) => h !== canonicalHost(h))) return fail(HOST_MSG);
    return validateNameservers(at.NS);
  }
  // DNS rule: a CNAME is the only record on its name, so exactly one of CNAME or A.
  if ((at.CNAME !== undefined) === (at.A !== undefined)) return fail('Point the pod at one host name, or at IP addresses.');
  if (at.CNAME !== undefined) {
    if (at.MX) return fail(MX_NEEDS_A);
    if (at.TXT) return fail(TXT_AT_NEEDS_A);
    if (at.CNAME !== canonicalHost(at.CNAME)) return fail(HOST_MSG);
    const h = validateHostname(at.CNAME);
    if (!h.ok) return h;
  }
  if (at.A) {
    const a = validateA(at.A);
    if (!a.ok) return a;
  }
  if (at.MX) {
    const m = validateMx(at.MX);
    if (!m.ok) return m;
    if (at.MX.some((x) => x.host !== canonicalHost(x.host))) return fail(HOST_MSG);
  }
  if (at.TXT) {
    const t = validateAtTxt(at.TXT);
    if (!t.ok) return t;
  }
  return validateSubs(r, at);
}

/** The sub-names (every key but "@") of records already checked for shape; `at` is the pod's "@" set ({} if none). */
function validateSubs(r: Record<string, unknown>, at: RecordTypes): Result {
  const subs = Object.keys(r).filter((k) => k !== '@');
  const kinds = subs.map((k) => [k, subKind(k)] as const);
  if (kinds.filter(([, kind]) => kind === 'txt').length > MAX_TXT_NAMES) return fail(`A pod can have at most ${MAX_TXT_NAMES} TXT names.`);
  if (kinds.filter(([, kind]) => kind === 'dkim').length > MAX_DKIM) return fail(`A pod can have at most ${MAX_DKIM} DKIM selectors.`);
  for (const [k, kind] of kinds) {
    if (k === '_domainkey') return fail(DKIM_NAME_MSG);
    if (!kind) return fail(TXT_NAME_MSG);
    if (kind === 'txt' && PODU_TXT_LABELS.has(k)) return fail(PODU_NAME);
  }
  // Email-auth only with approved MX: MX reaches "@" only through an approved request, and every write path comes here.
  const mx = !!at.MX?.length;
  const emailAuth = (at.TXT ?? []).some(isSpf) || kinds.some(([k, kind]) => kind === 'dmarc' || kind === 'dkim' || MAIL_POLICY_LABELS.has(k));
  if (emailAuth && !mx) return fail(EMAIL_AUTH_NEEDS_MX);
  for (const [k, kind] of kinds) {
    const v = validateSub(kind!, r[k] as RecordTypes);
    if (!v.ok) return v;
  }
  // Email values only at their own names: SPF on "@", DMARC at `_dmarc`, DKIM keys at `<selector>._domainkey`.
  const general: [string, string[]][] = [
    [AT_LABEL, at.TXT ?? []],
    ...kinds.filter(([, kind]) => kind === 'txt').map(([k]): [string, string[]] => [k, (r[k] as RecordTypes).TXT ?? []]),
  ];
  for (const [label, list] of general) {
    for (const v of list) {
      const problem = emailValueProblem(label, v, mx);
      if (problem) return fail(problem);
    }
  }
  return { ok: true };
}

/** An owner edit that moves a pod with MX records to a CNAME host: the MX records have to go first. */
export const MX_SWITCH = `Remove the MX records first: ${MX_NEEDS_A}`;
/** An owner edit that moves a pod with TXT on its name to a CNAME host: those TXT values have to go first. */
export const TXT_SWITCH = `Remove the TXT records on the pod name first: ${TXT_AT_NEEDS_A}`;
/** Email (MX) records are added only on request, checked by hand. */
export const MX_ON_REQUEST = 'Email (MX) records are added on request. Ask from My Pods.';

/**
 * Records with the email records taken out: `_dmarc`, every `<selector>._domainkey`, the mail-policy names, and SPF,
 * DMARC and DKIM values on any other name (a copy; the input is left as it is). A name left without values goes too
 * ("@" keeps its other records). Email records exist only beside approved MX, so whatever removes MX removes these.
 */
export function withoutEmailAuth(records: PodRecords): PodRecords {
  // Object.fromEntries and spread define own properties, so a stored "__proto__" label stays a plain key.
  return Object.fromEntries(
    Object.entries(records).flatMap(([k, set]): [string, RecordTypes][] => {
      if (isEmailAuthName(k) || MAIL_POLICY_LABELS.has(k)) return [];
      if (!set.TXT) return [[k, set]];
      const kept = set.TXT.filter((v) => !isEmailTxtValue(v));
      if (kept.length === set.TXT.length) return [[k, set]];
      const rest = { ...set };
      if (kept.length) rest.TXT = kept;
      else delete rest.TXT;
      return k === AT_LABEL || Object.keys(rest).length ? [[k, rest]] : [];
    }),
  );
}

/**
 * True for a TXT entry that is an email record and goes when the pod's MX records go: an email preset (SPF, DMARC,
 * DKIM), any entry whose value is SPF, DMARC or a DKIM key, or a custom record on a mail-policy, `_dmarc` or DKIM name.
 */
export function isEmailTxtEntry(entry: Pick<TxtEntry, 'preset' | 'value' | 'name'>): boolean {
  if (txtPreset(entry.preset)?.needs === 'mx') return true;
  if (typeof entry.value === 'string' && isEmailTxtValue(entry.value)) return true;
  if (entry.preset !== 'custom' || typeof entry.name !== 'string') return false;
  const name = entry.name.trim().toLowerCase();
  return MAIL_POLICY_LABELS.has(name) || name === DMARC_LABEL || name === '_domainkey' || name.endsWith('._domainkey');
}

/**
 * The MX list an owner's edit leaves on the pod. `mx` in a PATCH body means:
 * - omitted: keep the pod's current (approved) MX records;
 * - []: remove every MX record (self-service, no approval needed);
 * - anything else: refused, MX is added only through a request.
 * A pod that keeps MX can't move to a CNAME host (MX sits next to A only).
 */
export function resolveEditMx(input: ClaimTarget, current: MxEntry[]): { ok: true; mx: MxEntry[] } | { ok: false; error: string } {
  if (input.mx?.length) return fail(MX_ON_REQUEST);
  const mx = input.mx === undefined ? current : [];
  return input.host !== 'server' && mx.length ? fail(MX_SWITCH) : { ok: true, mx };
}

/**
 * buildRecords options. `edit`: an owner's edit, so TXT left on the name of a pod moving to a CNAME host reads as
 * TXT_SWITCH. `atTxtNow`: whether the pod has TXT on its name now; false means TXT there on a CNAME host is new, so it
 * reads as TXT_AT_NEEDS_A (as on a pod already on a CNAME host); unknown reads as a move. `dropEmailAuth`: the edit removes the pod's MX records, so the email records go in the same write.
 * `ctx`: the signed-in login and the pod name, which turn TXT presets into record names (needed when `txt` is sent).
 */
export type BuildOptions = { edit?: boolean; atTxtNow?: boolean; dropEmailAuth?: boolean; ctx?: TxtContext };

/**
 * An owner's edit: the target to build (with the MX list it leaves on the pod) and the build options. `now`, the pod's
 * current records, tells a move away from TXT on the pod name (TXT_SWITCH) from new TXT there (TXT_AT_NEEDS_A).
 */
export function resolveEdit(
  input: ClaimTarget,
  current: MxEntry[],
  ctx?: TxtContext,
  now?: PodRecords,
): { ok: true; target: ClaimTarget; opts: BuildOptions } | { ok: false; error: string } {
  const mx = resolveEditMx(input, current);
  if (!mx.ok) return mx;
  const removesMx = input.mx !== undefined && input.mx.length === 0 && current.length > 0;
  const atTxtNow = now ? !!now['@']?.TXT?.length : undefined;
  return { ok: true, target: { ...input, mx: mx.mx }, opts: { edit: true, atTxtNow, dropEmailAuth: removesMx, ctx } };
}

/** buildRecords for an owner's edit of an existing pod: the edit's MX rules above, then the same record rules. */
export function buildEditRecords(input: ClaimTarget, current: MxEntry[] = [], ctx?: TxtContext, now?: PodRecords): ReturnType<typeof buildRecords> {
  const edit = resolveEdit(input, current, ctx, now);
  return edit.ok ? buildRecords(edit.target, edit.opts) : edit;
}

/** A Fly.io-style preset on a name under the pod that still needs A records on the pod. */
export const presetNeedsA = (title: string) => `${title} verification needs A records. Point the pod at your server's IP address first.`;
/** A second value for a preset that holds one. */
export const presetOnce = (p: Pick<TxtPreset, 'id' | 'title'>, label: string) =>
  p.id === 'dkim' ? `${label} already has a DKIM key.` : `Only one ${p.title} record is allowed on a pod.`;

/** The same TXT value twice at one name: DNS holds it once, so a second copy is refused rather than merged silently. */
export const DUPLICATE_VALUE = 'That value is already there.';

/** The pod a TXT list is checked against: A records, approved MX, not pointed yet, an edit that may move TXT off the pod name. */
type TxtPod = { a: boolean; mx: boolean; unpointed: boolean; edit: boolean };

/** Why TXT on the pod name can't sit on this pod, or null: A records only. */
function atMisfit(pod: TxtPod): string | null {
  if (pod.unpointed) return TXT_AT_NEEDS_POINT;
  return pod.a ? null : pod.edit ? TXT_SWITCH : TXT_AT_NEEDS_A;
}

/** Why `preset` can't sit on this pod, or null. */
function presetMisfit(preset: TxtPreset, pod: TxtPod): string | null {
  if (preset.needs === 'mx') return pod.mx ? null : EMAIL_AUTH_NEEDS_MX;
  if (preset.where === 'at') return atMisfit(pod);
  if (preset.needs === 'a' && (pod.unpointed || !pod.a)) return presetNeedsA(preset.title);
  return null;
}

type NamedValue = { label: string; value: string };
type Resolved = { ok: true; item: NamedValue } | { ok: false; error: string };

/** A custom entry as a named value: the typed name (parseCustomName), TXT on "@" for A pods only, the value rules. */
function resolveCustom(e: TxtEntry, pod: TxtPod): Resolved {
  const name = parseCustomName(e.name, { mx: pod.mx });
  if (!name.ok) return name;
  const misfit = name.name === AT_LABEL ? atMisfit(pod) : null;
  if (misfit) return fail(misfit);
  const parsed = parseCustomValue(e.value, name.name, { mx: pod.mx });
  return parsed.ok ? { ok: true, item: { label: name.name, value: parsed.value } } : parsed;
}

/** A preset entry as a named value: the pod can hold it, the value's shape, and the name the preset derives. */
function resolvePreset(preset: TxtPreset, e: TxtEntry, ctx: TxtContext | undefined, pod: TxtPod): Resolved {
  const misfit = presetMisfit(preset, pod);
  if (misfit) return fail(misfit);
  const parsed = preset.parse(e.value, { podName: ctx?.podName ?? '' });
  if (!parsed.ok) return parsed;
  if (preset.id === 'ghpages' && !ctx?.login) return fail(GHPAGES_NEEDS_GITHUB);
  return { ok: true, item: { label: preset.name({ login: ctx?.login ?? '', selector: e.selector }), value: parsed.value } };
}

/**
 * Turns TXT entries into named values, checking each: a known preset, a DKIM selector from the list (and only for
 * DKIM), a typed name only for a custom record, the pod can hold it, the value's shape, and one value for a
 * single-value preset. The server derives every preset name; only a custom record names itself, within its rules.
 */
function resolveTxt(entries: readonly TxtEntry[], ctx: TxtContext | undefined, pod: TxtPod): { ok: true; list: NamedValue[] } | { ok: false; error: string } {
  const list: NamedValue[] = [];
  const once = new Set<string>();
  const seen = new Set<string>();
  for (const e of entries) {
    const preset = txtPreset(e.preset);
    if (!preset) return fail(PICK_PRESET);
    if (preset.id === 'dkim' ? !isDkimSelector(e.selector) : e.selector !== undefined) return fail(preset.id === 'dkim' ? PICK_SELECTOR : SELECTOR_ONLY_DKIM);
    if (preset.id !== 'custom' && e.name !== undefined) return fail(NAME_ONLY_CUSTOM);
    const resolved = preset.id === 'custom' ? resolveCustom(e, pod) : resolvePreset(preset, e, ctx, pod);
    if (!resolved.ok) return resolved;
    const { label, value } = resolved.item;
    if (!preset.multi) {
      if (once.has(label)) return fail(presetOnce(preset, label));
      once.add(label);
    }
    const key = `${label}\n${value}`;
    if (seen.has(key)) return fail(DUPLICATE_VALUE);
    seen.add(key);
    list.push({ label, value });
  }
  return { ok: true, list };
}

export function buildRecords(input: ClaimTarget, opts: BuildOptions = {}): { ok: true; records: PodRecords } | { ok: false; error: string } {
  const targets = splitTargets(input.target);
  if (targets.some(looksIpv6)) return fail(IPV4_ONLY);
  const records: PodRecords = Object.create(null);
  if (input.host === 'server') {
    if (!targets.length || targets.some((t) => !ipaddr.IPv4.isValid(t))) return fail("Enter your server's public IPv4 address.");
    records['@'] = { A: targets };
  } else {
    // A comma reads as a list; anything else (stray spaces) is just an invalid host name.
    if (input.target.includes(',')) return fail('A CNAME points at exactly one host name.');
    records['@'] = { CNAME: canonicalHost(input.target) };
  }
  if (input.mx?.length) {
    // Check the raw list first so its messages (count, IP, duplicates) win over the canonical-form check.
    const m = validateMx(input.mx);
    if (!m.ok) return m;
    records['@'].MX = input.mx.map((x) => ({ priority: x.priority, host: canonicalHost(x.host) }));
  }
  // An edit that removes MX drops the email records with it: those entries are left out before they are checked.
  const txt = opts.dropEmailAuth ? (input.txt ?? []).filter((t) => !isEmailTxtEntry(t)) : (input.txt ?? []);
  const pod: TxtPod = { a: input.host === 'server', mx: !!input.mx?.length, unpointed: false, edit: !!opts.edit && opts.atTxtNow !== false };
  const resolved = resolveTxt(txt, opts.ctx, pod);
  if (!resolved.ok) return resolved;
  addTxt(records, resolved.list);
  for (const d of input.dkimCname ?? []) {
    if (!isDkimSelector(d.selector)) return fail(PICK_SELECTOR);
    const label = `${d.selector}._domainkey`;
    if (records[label]) return fail(DKIM_MSG);
    records[label] = { CNAME: canonicalHost(d.target) };
  }
  const out = opts.dropEmailAuth ? withoutEmailAuth(records) : records;
  if (opts.edit && out['@'].CNAME !== undefined && out['@'].TXT) return fail(TXT_SWITCH);
  const v = validateRecords(out);
  return v.ok ? { ok: true, records: out } : v;
}

/** Adds named TXT values to `records`, grouped by name. */
function addTxt(records: PodRecords, list: readonly NamedValue[]): void {
  for (const t of list) {
    const prev = records[t.label];
    records[t.label] = { ...prev, TXT: [...(prev?.TXT ?? []), t.value] };
  }
}

/**
 * The records of a reserved pod from a PATCH without host and target: TXT on names under the pod only (presets that
 * need nothing else, and custom `_x` names). MX comes only by request and needs A records; DKIM, DMARC and SPF need MX; the pod name holds
 * nothing until the pod is pointed.
 */
export function buildUnpointedRecords(input: PodEdit, ctx?: TxtContext): { ok: true; records: PodRecords } | { ok: false; error: string } {
  if (input.mx?.length) return fail(MX_ON_REQUEST);
  if (input.dkimCname?.length) return fail(EMAIL_AUTH_NEEDS_MX);
  const resolved = resolveTxt(input.txt ?? [], ctx, { a: false, mx: false, unpointed: true, edit: false });
  if (!resolved.ok) return resolved;
  const records: PodRecords = Object.create(null);
  addTxt(records, resolved.list);
  // A plain copy: drizzle needs one.
  const out: PodRecords = { ...records };
  const v = validateRecords(out, { unpointed: true });
  return v.ok ? { ok: true, records: out } : v;
}

export function toRecordSets(podName: string, r: PodRecords): RecordSet[] {
  const out: RecordSet[] = [];
  for (const [key, set] of Object.entries(r)) {
    const relativeName = key === '@' ? podName : `${key}.${podName}`;
    if (set.CNAME) out.push({ relativeName, type: 'CNAME', values: [set.CNAME] });
    if (set.A?.length) out.push({ relativeName, type: 'A', values: set.A });
    if (set.MX?.length) out.push({ relativeName, type: 'MX', values: set.MX.map(mxValue) });
    if (set.TXT?.length) out.push({ relativeName, type: 'TXT', values: set.TXT });
    if (set.NS?.length) out.push({ relativeName, type: 'NS', values: set.NS });
  }
  return out;
}
