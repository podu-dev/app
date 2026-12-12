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
export const TARGET_HOST_IDS = ['vercel', 'netlify', 'ghpages', 'render', 'cfpages', 'railway', 'flyio', 'codeberg', 'hashnode', 'surge', 'azureswa', 'heroku', 'digitalocean', 'gitlab', 'other', 'server'] as const;
export type Host = (typeof TARGET_HOST_IDS)[number] | 'ns';
export type RecordTypes = { CNAME?: string; A?: string[]; MX?: MxEntry[]; TXT?: string[]; NS?: string[] };
export type PodRecords = Record<string, RecordTypes>;
export type TxtEntry = { preset: TxtPresetId; value: string; selector?: DkimSelector; name?: string };
export type DkimCnameEntry = { selector: DkimSelector; target: string };
export type TxtContext = { login: string; podName: string };
export type ClaimTarget = {
  host: Exclude<Host, 'ns'>;
  target: string;
  txt?: TxtEntry[];
  dkimCname?: DkimCnameEntry[];
  mx?: MxEntry[];
};
export type PodEdit = Omit<ClaimTarget, 'host' | 'target'> & Partial<Pick<ClaimTarget, 'host' | 'target'>>;
export const isPointing = (e: PodEdit): e is ClaimTarget => e.host !== undefined && e.target !== undefined;
export type RecordSet = { relativeName: string; type: 'CNAME' | 'A' | 'MX' | 'TXT' | 'NS'; values: string[] };

export const MAX_TXT_NAMES = 5;
export const TXT_SET_CHARS_MAX = 4000;
export const MAX_AT_TXT = 5;
export const MAX_DKIM = 3;
export const DKIM_LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\._domainkey$/;
export const DMARC_LABEL = '_dmarc';
export const MAX_A_RECORDS = 2;
const HOST_MSG = 'Enter the host name in lowercase without a trailing dot.';
const MX_NEEDS_A = 'MX records can only sit next to A records, not a CNAME.';
const TXT_NAME_MSG = 'TXT names must start with an underscore, like _atproto.';
export const TXT_AT_NEEDS_A = "TXT on the pod name needs A records; a CNAME can't have other records beside it.";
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

function validateAtTxt(list: string[]): Result {
  if (list.length < 1 || list.length > MAX_AT_TXT) return fail(`Use 1 to ${MAX_AT_TXT} TXT values on the pod name.`);
  const t = validateTxtList(list);
  if (!t.ok) return t;
  return list.filter(isSpf).length > 1 ? fail('Only one SPF record (v=spf1) is allowed on the pod name.') : { ok: true };
}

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
  if ((set.CNAME !== undefined) === (set.TXT !== undefined)) return fail(DKIM_MSG);
  if (set.CNAME !== undefined) return set.CNAME !== canonicalHost(set.CNAME) ? fail(HOST_MSG) : validateHostname(set.CNAME, { underscoreLabels: true });
  if (set.TXT?.length !== 1) return fail(DKIM_MSG);
  const t = validateTxtValue(set.TXT[0]);
  if (!t.ok) return t;
  return isDkimKey(set.TXT[0]) ? { ok: true } : fail(DKIM_MSG);
}

export const splitTargets = (target: string): string[] => target.split(/[\s,]+/).filter(Boolean).map(canonicalHost);

export const parseMxPriority = (v: string): number => (/^\d{1,6}$/.test(v.trim()) ? Number(v.trim()) : NaN);

export const mxValue = (m: MxEntry) => `${m.priority} ${m.host}`;

function validateA(list: string[]): Result {
  if (list.length < 1 || list.length > MAX_A_RECORDS) return fail(`Use 1 or ${MAX_A_RECORDS} IPv4 addresses.`);
  for (const ip of list) {
    const v = validatePublicIp(ip);
    if (!v.ok) return v;
  }
  return new Set(list).size === list.length ? { ok: true } : fail('Each IP address must be different.');
}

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
  const mx = !!at.MX?.length;
  const emailAuth = (at.TXT ?? []).some(isSpf) || kinds.some(([k, kind]) => kind === 'dmarc' || kind === 'dkim' || MAIL_POLICY_LABELS.has(k));
  if (emailAuth && !mx) return fail(EMAIL_AUTH_NEEDS_MX);
  for (const [k, kind] of kinds) {
    const v = validateSub(kind!, r[k] as RecordTypes);
    if (!v.ok) return v;
  }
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

export const MX_SWITCH = `Remove the MX records first: ${MX_NEEDS_A}`;
export const TXT_SWITCH = `Remove the TXT records on the pod name first: ${TXT_AT_NEEDS_A}`;
export const MX_ON_REQUEST = 'Email (MX) records are added on request. Ask from My Pods.';

export function withoutEmailAuth(records: PodRecords): PodRecords {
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

export function isEmailTxtEntry(entry: Pick<TxtEntry, 'preset' | 'value' | 'name'>): boolean {
  if (txtPreset(entry.preset)?.needs === 'mx') return true;
  if (typeof entry.value === 'string' && isEmailTxtValue(entry.value)) return true;
  if (entry.preset !== 'custom' || typeof entry.name !== 'string') return false;
  const name = entry.name.trim().toLowerCase();
  return MAIL_POLICY_LABELS.has(name) || name === DMARC_LABEL || name === '_domainkey' || name.endsWith('._domainkey');
}

export function resolveEditMx(input: ClaimTarget, current: MxEntry[]): { ok: true; mx: MxEntry[] } | { ok: false; error: string } {
  if (input.mx?.length) return fail(MX_ON_REQUEST);
  const mx = input.mx === undefined ? current : [];
  return input.host !== 'server' && mx.length ? fail(MX_SWITCH) : { ok: true, mx };
}

export type BuildOptions = { edit?: boolean; atTxtNow?: boolean; dropEmailAuth?: boolean; ctx?: TxtContext };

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

export function buildEditRecords(input: ClaimTarget, current: MxEntry[] = [], ctx?: TxtContext, now?: PodRecords): ReturnType<typeof buildRecords> {
  const edit = resolveEdit(input, current, ctx, now);
  return edit.ok ? buildRecords(edit.target, edit.opts) : edit;
}

export const presetNeedsA = (title: string) => `${title} verification needs A records. Point the pod at your server's IP address first.`;
export const presetOnce = (p: Pick<TxtPreset, 'id' | 'title'>, label: string) =>
  p.id === 'dkim' ? `${label} already has a DKIM key.` : `Only one ${p.title} record is allowed on a pod.`;

export const DUPLICATE_VALUE = 'That value is already there.';

type TxtPod = { a: boolean; mx: boolean; unpointed: boolean; edit: boolean };

function atMisfit(pod: TxtPod): string | null {
  if (pod.unpointed) return TXT_AT_NEEDS_POINT;
  return pod.a ? null : pod.edit ? TXT_SWITCH : TXT_AT_NEEDS_A;
}

function presetMisfit(preset: TxtPreset, pod: TxtPod): string | null {
  if (preset.needs === 'mx') return pod.mx ? null : EMAIL_AUTH_NEEDS_MX;
  if (preset.where === 'at') return atMisfit(pod);
  if (preset.needs === 'a' && (pod.unpointed || !pod.a)) return presetNeedsA(preset.title);
  return null;
}

type NamedValue = { label: string; value: string };
type Resolved = { ok: true; item: NamedValue } | { ok: false; error: string };

function resolveCustom(e: TxtEntry, pod: TxtPod): Resolved {
  const name = parseCustomName(e.name, { mx: pod.mx });
  if (!name.ok) return name;
  const misfit = name.name === AT_LABEL ? atMisfit(pod) : null;
  if (misfit) return fail(misfit);
  const parsed = parseCustomValue(e.value, name.name, { mx: pod.mx });
  return parsed.ok ? { ok: true, item: { label: name.name, value: parsed.value } } : parsed;
}

function resolvePreset(preset: TxtPreset, e: TxtEntry, ctx: TxtContext | undefined, pod: TxtPod): Resolved {
  const misfit = presetMisfit(preset, pod);
  if (misfit) return fail(misfit);
  const parsed = preset.parse(e.value, { podName: ctx?.podName ?? '' });
  if (!parsed.ok) return parsed;
  if (preset.id === 'ghpages' && !ctx?.login) return fail(GHPAGES_NEEDS_GITHUB);
  return { ok: true, item: { label: preset.name({ login: ctx?.login ?? '', selector: e.selector }), value: parsed.value } };
}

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
    if (input.target.includes(',')) return fail('A CNAME points at exactly one host name.');
    records['@'] = { CNAME: canonicalHost(input.target) };
  }
  if (input.mx?.length) {
    const m = validateMx(input.mx);
    if (!m.ok) return m;
    records['@'].MX = input.mx.map((x) => ({ priority: x.priority, host: canonicalHost(x.host) }));
  }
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

function addTxt(records: PodRecords, list: readonly NamedValue[]): void {
  for (const t of list) {
    const prev = records[t.label];
    records[t.label] = { ...prev, TXT: [...(prev?.TXT ?? []), t.value] };
  }
}

export function buildUnpointedRecords(input: PodEdit, ctx?: TxtContext): { ok: true; records: PodRecords } | { ok: false; error: string } {
  if (input.mx?.length) return fail(MX_ON_REQUEST);
  if (input.dkimCname?.length) return fail(EMAIL_AUTH_NEEDS_MX);
  const resolved = resolveTxt(input.txt ?? [], ctx, { a: false, mx: false, unpointed: true, edit: false });
  if (!resolved.ok) return resolved;
  const records: PodRecords = Object.create(null);
  addTxt(records, resolved.list);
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
