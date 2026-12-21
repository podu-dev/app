/**
 * TXT presets: a TXT record is added by picking what it is for. The preset sets the record name; the user enters the
 * value. Names with a variable part take it from data Podu has (GitHub Pages: the user's GitHub login) or from a fixed list
 * (DKIM selector). The one exception is `custom` ("Custom TXT record"): the user types the name, `@` or one `_x` label,
 * checked by parseCustomName. One registry for the UI and the API: plain constants and pure functions, no server
 * imports.
 *
 * Names and value shapes were checked against each service's docs and the matching guide on 2026-11-19. Value checks
 * are never stricter than the service: a prefix check where the service documents only the prefix.
 */
import { PLATFORM_LABELS } from '../dns/platform-labels';
import type { PodRecords } from './records';
import { SHARED_LABELS, SHARED_PRESETS } from './shared-presets';
import {
  DKIM_MSG,
  DMARC_MSG,
  EMAIL_AUTH_NEEDS_MX,
  isDkimKey,
  isDmarc,
  isEmailTxtValue,
  isSpf,
  MAIL_POLICY_LABELS,
  SPF_MSG,
  TXT_LABEL_RE,
} from './txt-values';
import { validateTxtValue } from './validate';

export const TXT_PRESET_IDS = [
  'atproto',
  'discord',
  'ghpages',
  'railway',
  'codeberg',
  'gitlab',
  'fly',
  'acme',
  'search-console',
  'replit',
  'zoho',
  'at-other',
  'custom',
  'spf',
  'dmarc',
  'dkim',
] as const;
export type TxtPresetId = (typeof TXT_PRESET_IDS)[number];

/**
 * DKIM selectors a pod may use: the documented defaults of common providers (Microsoft 365
 * selector1/selector2, Google Workspace google, Mailchimp/SendGrid-style s1/s2/k1, Resend resend, Zoho Mail zoho
 * (/guides/zoho-mail) and a plain "mail".
 */
export const DKIM_SELECTORS = ['selector1', 'selector2', 'google', 's1', 's2', 'k1', 'resend', 'zoho', 'mail'] as const;
export type DkimSelector = (typeof DKIM_SELECTORS)[number];
export const isDkimSelector = (v: unknown): v is DkimSelector => typeof v === 'string' && (DKIM_SELECTORS as readonly string[]).includes(v);

/** The label of a TXT value on the pod's own name. */
export const AT_LABEL = '@';
export const GHPAGES_PREFIX = '_github-pages-challenge-';
/** GitHub Pages names its record after the GitHub username: without a linked GitHub account there is no name to use. */
export const GHPAGES_NEEDS_GITHUB =
  'GitHub Pages names this record after your GitHub username, and no GitHub account is linked to your Podu account. To link one, sign in with GitHub using the same verified email address.';

/** Unknown preset, or none (API and forms). */
export const PICK_PRESET = 'Pick what the record is for.';
/** A DKIM selector outside DKIM_SELECTORS, or none. */
export const PICK_SELECTOR = `Pick the DKIM selector from the list: ${DKIM_SELECTORS.join(', ')}.`;
/** A selector sent with a preset that is not DKIM. */
export const SELECTOR_ONLY_DKIM = 'Only a DKIM key takes a selector.';

/**
 * `login`: the user's GitHub login (GitHub Pages), '' when no GitHub account is linked. `name`: the typed name of a
 * custom record (already checked by parseCustomName).
 */
export type TxtNameCtx = { login: string; selector?: DkimSelector; name?: string };
export type TxtParse = { ok: true; value: string } | { ok: false; error: string };

export type TxtPreset = {
  id: TxtPresetId;
  /** Shown in the "What is it for?" picker. */
  title: string;
  group: 'verify' | 'email';
  /** The record name relative to the pod: '@' (the pod name), '_x', '<selector>._domainkey', or the typed name. */
  name: (ctx: TxtNameCtx) => string;
  /** 'at': the pod name itself; 'sub': a name under it; 'custom': the name the user types ('@' or one `_x` label). */
  where: 'sub' | 'at' | 'custom';
  /** 'a': only on a pod with A records; 'mx': only while the pod has approved MX records. */
  needs: 'any' | 'a' | 'mx';
  /** Placeholder for the value field. */
  valueHint: string;
  /** Checks a pasted value; returns it trimmed. */
  parse: (raw: string, ctx: { podName: string }) => TxtParse;
  /** True when one pod may hold several values of this preset (TXT on the pod name). */
  multi: boolean;
  /** The www guide slug for this service, if there is one. */
  guide?: string;
};

const ok = (value: string): TxtParse => ({ ok: true, value });
const no = (error: string): TxtParse => ({ ok: false, error });

/** The common value rules (1–TXT_VALUE_MAX printable ASCII) after trimming, then the preset's own shape check. */
function checked(shape: (v: string) => string | null): TxtPreset['parse'] {
  return (raw) => {
    const v = typeof raw === 'string' ? raw.trim() : '';
    const base = validateTxtValue(v);
    if (!base.ok) return no(base.error);
    const problem = shape(v);
    return problem ? no(problem) : ok(v);
  };
}

/** A value that must start with `prefix` (any case) followed by at least one non-space character. */
const prefixed = (prefix: string, msg: string) => {
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\S+`, 'i');
  return checked((v) => (re.test(v) ? null : msg));
};

// Bluesky (atproto): `did=` and a did:plc or did:web identifier (https://atproto.com/specs/handle).
const ATPROTO_RE = /^did=did:(plc|web):\S+$/;
// Discord: `dh=` and a hex hash (/guides/discord).
const DISCORD_RE = /^dh=[0-9a-f]+$/i;
// ACME DNS-01 (RFC 8555 §8.4): the TXT value is the base64url SHA-256 digest of the key authorisation, 43 characters.
const ACME_RE = /^[A-Za-z0-9_-]{43}$/;
export const ACME_MSG = 'Paste the TXT value your ACME client shows (43 characters).';
// Codeberg Pages (git-pages): the HTTPS clone address of the repository (https://docs.codeberg.org/codeberg-pages/using-custom-domain/).
const CODEBERG_RE = /^https:\/\/codeberg\.org\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.git$/;

const sub = (label: string) => () => label;
const at = () => AT_LABEL;

export const TXT_PRESETS: readonly TxtPreset[] = [
  {
    id: 'atproto',
    title: 'Bluesky handle',
    group: 'verify',
    name: sub('_atproto'),
    where: 'sub',
    needs: 'any',
    valueHint: 'did=did:plc:…',
    parse: checked((v) => (ATPROTO_RE.test(v) ? null : 'A Bluesky value starts with did=did:plc: or did=did:web:, like did=did:plc:abc123.')),
    multi: false,
    guide: 'bluesky',
  },
  {
    id: 'discord',
    title: 'Discord',
    group: 'verify',
    name: sub('_discord'),
    where: 'sub',
    needs: 'any',
    valueHint: 'dh=…',
    parse: checked((v) => (DISCORD_RE.test(v) ? null : 'A Discord value is dh= followed by digits and letters a–f, like dh=0123abcd.')),
    multi: false,
    guide: 'discord',
  },
  {
    id: 'ghpages',
    title: 'GitHub Pages',
    group: 'verify',
    // GitHub logins are letters, digits and dashes (at most 39), so the name is one DNS label of at most 63 characters.
    name: ({ login }) => `${GHPAGES_PREFIX}${login.toLowerCase()}`,
    where: 'sub',
    needs: 'any',
    valueHint: 'The value GitHub shows',
    parse: checked((v) => (/\s/.test(v) ? 'Paste the value GitHub shows, without spaces.' : null)),
    multi: false,
    guide: 'github-pages',
  },
  {
    id: 'railway',
    title: 'Railway',
    group: 'verify',
    name: sub('_railway-verify'),
    where: 'sub',
    needs: 'any',
    valueHint: 'railway-verify=…',
    parse: prefixed('railway-verify=', 'A Railway value starts with railway-verify=, like railway-verify=abc123.'),
    multi: false,
    guide: 'railway',
  },
  {
    id: 'codeberg',
    title: 'Codeberg Pages',
    group: 'verify',
    name: sub('_git-pages-repository'),
    where: 'sub',
    needs: 'any',
    valueHint: 'https://codeberg.org/you/repo.git',
    parse: checked((v) =>
      CODEBERG_RE.test(v) ? null : 'Use the HTTPS clone address of your Codeberg repository, like https://codeberg.org/alice/pages.git.',
    ),
    multi: false,
    guide: 'codeberg-pages',
  },
  {
    id: 'gitlab',
    title: 'GitLab Pages',
    group: 'verify',
    // GitLab checks this name again from time to time, so the record stays (/guides/gitlab-pages).
    name: sub('_gitlab-pages-verification-code'),
    where: 'sub',
    needs: 'any',
    valueHint: 'gitlab-pages-verification-code=…',
    parse: prefixed(
      'gitlab-pages-verification-code=',
      'A GitLab value starts with gitlab-pages-verification-code=, like gitlab-pages-verification-code=abc123.',
    ),
    multi: false,
    guide: 'gitlab-pages',
  },
  {
    id: 'fly',
    title: 'Fly.io',
    group: 'verify',
    // Fly.io needs this on a pod with A records (no AAAA, no `_acme-challenge` CNAME on a pod): /guides/fly-io.
    name: sub('_fly-ownership'),
    where: 'sub',
    needs: 'a',
    valueHint: 'The value Fly shows',
    parse: checked(() => null),
    multi: false,
    guide: 'fly-io',
  },
  {
    id: 'acme',
    title: 'Let’s Encrypt DNS-01 (_acme-challenge)',
    group: 'verify',
    // DNS-01 keeps working. Several values, because a certificate for the pod and one for a
    // second order (or a renewal overlapping an old value) each publish their own value at the same name.
    name: sub('_acme-challenge'),
    where: 'sub',
    needs: 'any',
    valueHint: 'The 43-character value your ACME client shows',
    parse: checked((v) => (ACME_RE.test(v) ? null : ACME_MSG)),
    multi: true,
    guide: 'own-server',
  },
  {
    id: 'search-console',
    title: 'Google Search Console (Domain)',
    group: 'verify',
    name: at,
    where: 'at',
    needs: 'a',
    valueHint: 'google-site-verification=…',
    parse: prefixed('google-site-verification=', 'A Google value starts with google-site-verification=, like google-site-verification=abc123.'),
    multi: true,
    guide: 'search-console-domain',
  },
  {
    id: 'replit',
    title: 'Replit',
    group: 'verify',
    name: at,
    where: 'at',
    needs: 'a',
    valueHint: 'replit-verify=…',
    parse: prefixed('replit-verify=', 'A Replit value starts with replit-verify=, like replit-verify=abc123.'),
    multi: true,
    guide: 'replit',
  },
  {
    id: 'zoho',
    title: 'Zoho Mail (domain check)',
    group: 'verify',
    name: at,
    where: 'at',
    needs: 'a',
    valueHint: 'zoho-verification=…',
    parse: prefixed('zoho-verification=', 'A Zoho value starts with zoho-verification=, like zoho-verification=zb12345678.zmverify.zoho.com.'),
    multi: true,
    guide: 'zoho-mail',
  },
  {
    id: 'at-other',
    title: 'Another service that checks the pod name',
    group: 'verify',
    name: at,
    where: 'at',
    needs: 'a',
    valueHint: 'The value the service shows',
    parse: checked((v) => (isSpf(v) ? 'For an SPF record, pick SPF (email).' : null)),
    multi: true,
  },
  {
    id: 'custom',
    title: 'Custom TXT record',
    group: 'verify',
    name: ({ name }) => name ?? '',
    where: 'custom',
    needs: 'any',
    valueHint: 'The value the service shows',
    // The common value rules only here; parseCustomValue adds the email rules, which depend on the name and the pod.
    parse: checked(() => null),
    multi: true,
  },
  {
    id: 'spf',
    title: 'SPF (email)',
    group: 'email',
    name: at,
    where: 'at',
    needs: 'mx',
    valueHint: 'v=spf1 include:_spf.example.com ~all',
    parse: checked((v) => (isSpf(v) ? null : SPF_MSG)),
    multi: false,
  },
  {
    id: 'dmarc',
    title: 'DMARC (email)',
    group: 'email',
    name: sub('_dmarc'),
    where: 'sub',
    needs: 'mx',
    valueHint: 'v=DMARC1; p=none',
    parse: checked((v) => (isDmarc(v) ? null : DMARC_MSG)),
    multi: false,
  },
  {
    id: 'dkim',
    title: 'DKIM key (email)',
    group: 'email',
    name: ({ selector }) => `${selector ?? ''}._domainkey`,
    where: 'sub',
    needs: 'mx',
    valueHint: 'v=DKIM1; k=rsa; p=…',
    parse: checked((v) => (isDkimKey(v) ? null : DKIM_MSG)),
    multi: false,
  },
];

export const txtPreset = (id: string): TxtPreset | undefined => TXT_PRESETS.find((p) => p.id === id);

/** Help text for the custom name field, and the message for a name that is not `@` or one `_x` label. */
export const CUSTOM_NAME_HELP = 'Use @ for the pod name, or a name that starts with an underscore, like _myservice.';
/** A custom name Podu uses itself (platform and shared verification labels). */
export const PODU_NAME = 'That name is used by Podu. Pick another one.';
/** A DMARC name or value outside the DMARC preset. */
export const PICK_DMARC = 'For a DMARC record, pick DMARC (email).';
/** A DKIM name or key outside the DKIM preset. */
export const PICK_DKIM = 'For a DKIM key, pick DKIM key (email).';
/** SPF on a name under the pod (RFC 7208: the policy sits on the domain that sends mail). */
export const SPF_AT_ONLY = 'SPF goes on the pod name (@).';
/** A `name` sent with a preset that sets its own name. */
export const NAME_ONLY_CUSTOM = 'Only a custom TXT record takes a name.';

/** The fixed `_x` names of the presets (GitHub Pages and DKIM names vary, so they are not here). */
const PRESET_SUB_NAMES: ReadonlySet<string> = new Set(
  TXT_PRESETS.filter((p) => p.where === 'sub' && p.id !== 'ghpages' && p.id !== 'dkim').map((p) => p.name({ login: '' })),
);

/**
 * `_x` names a pod may not hold: the protected platform labels and the shared verification sets, except preset names
 * (`_acme-challenge` is both) and mail-policy names (allowed beside approved MX). `_dmarc` and `_domainkey` have their
 * own rules.
 */
export const PODU_TXT_LABELS: ReadonlySet<string> = new Set(
  [...PLATFORM_LABELS, ...SHARED_LABELS].filter(
    (l) => TXT_LABEL_RE.test(l) && l !== '_dmarc' && l !== '_domainkey' && !PRESET_SUB_NAMES.has(l) && !MAIL_POLICY_LABELS.has(l),
  ),
);

export type CustomName = { ok: true; name: string } | { ok: false; error: string };

/**
 * The name of a custom record, trimmed and lower-cased: `@` (the pod name) or one `_x` label. Refused: anything else
 * (dots, wildcards, no underscore), Podu's own names, `_dmarc` and DKIM names (their presets), and mail-policy names
 * unless the pod has approved MX (`mx`).
 */
export function parseCustomName(raw: unknown, opts: { mx?: boolean } = {}): CustomName {
  if (typeof raw !== 'string') return { ok: false, error: CUSTOM_NAME_HELP };
  const name = raw.trim().toLowerCase();
  if (name === AT_LABEL) return { ok: true, name };
  if (name === '_dmarc') return { ok: false, error: PICK_DMARC };
  if (name === '_domainkey' || name.endsWith('._domainkey')) return { ok: false, error: PICK_DKIM };
  if (!TXT_LABEL_RE.test(name)) return { ok: false, error: CUSTOM_NAME_HELP };
  if (PODU_TXT_LABELS.has(name)) return { ok: false, error: PODU_NAME };
  if (MAIL_POLICY_LABELS.has(name) && !opts.mx) return { ok: false, error: EMAIL_AUTH_NEEDS_MX };
  return { ok: true, name };
}

/**
 * Why an email value (SPF, DMARC, DKIM key) can't sit at `label`, or null. Without approved MX none is allowed. With MX,
 * SPF goes on the pod name; DMARC and DKIM only at `_dmarc` and `<selector>._domainkey`, through their presets.
 */
export function emailValueProblem(label: string, value: string, mx: boolean): string | null {
  if (!isEmailTxtValue(value)) return null;
  if (!mx) return EMAIL_AUTH_NEEDS_MX;
  if (isSpf(value)) return label === AT_LABEL ? null : SPF_AT_ONLY;
  return isDmarc(value.trim()) ? PICK_DMARC : PICK_DKIM;
}

/** The value of a custom record at `name` (already parsed): the common value rules, trimmed, then the email rules. */
export function parseCustomValue(raw: string, name: string, opts: { mx?: boolean } = {}): TxtParse {
  const parsed = txtPreset('custom')!.parse(raw, { podName: '' });
  if (!parsed.ok) return parsed;
  const problem = emailValueProblem(name, parsed.value, !!opts.mx);
  return problem ? no(problem) : parsed;
}

/** What a pod offers: A records (own server), approved MX, or not pointed yet (reserved). */
export type PodTxtShape = { a: boolean; mx: boolean; unpointed: boolean };

/** True when `preset` may be added to a pod of this shape (the same rule the API applies). */
export function presetFits(preset: TxtPreset, pod: PodTxtShape): boolean {
  // A custom record fits any pod that holds TXT: `_x` names everywhere; the API checks a typed `@` like the '@' presets.
  if (preset.where === 'custom') return true;
  if (preset.needs === 'mx') return pod.mx;
  if (preset.needs === 'a' || preset.where === 'at') return pod.a && !pod.unpointed;
  return true;
}

/** The presets a pod of this shape can pick, in registry order; `group` narrows to verification or email. */
export const presetsFor = (pod: PodTxtShape, group?: TxtPreset['group']): TxtPreset[] =>
  TXT_PRESETS.filter((p) => (!group || p.group === group) && presetFits(p, pod));

/**
 * The preset a TXT value on the pod name belongs to, from its value: SPF, a known service prefix, or "another
 * service". Used where a form edits plain values on the pod name.
 */
export function atPresetFor(value: string): TxtPresetId {
  const v = value.trim();
  if (isSpf(v)) return 'spf';
  for (const id of ['search-console', 'replit', 'zoho'] as const) if (txtPreset(id)!.parse(v, { podName: '' }).ok) return id;
  return 'at-other';
}

/** A stored TXT record as a preset: the preset, the DKIM selector, and for a custom record its name. */
export type RecordPreset = { preset: TxtPresetId; selector?: DkimSelector; name?: string };

/**
 * A stored name and value as a custom record, or null when the custom rules refuse them. Stored records passed the
 * record rules, which allow mail-policy names only beside MX, so they are read as allowed here.
 */
function customRecord(label: string, value: string): RecordPreset | null {
  const name = parseCustomName(label, { mx: true });
  if (!name.ok || name.name !== label) return null;
  return parseCustomValue(value, label, { mx: false }).ok ? { preset: 'custom', name: label } : null;
}

/**
 * The preset a stored TXT record was made with, for display and for sending it back unchanged: matched by its name
 * (and on the pod name by its value). A name and value no preset makes read as a custom record when the custom rules
 * accept them, else null (they can't be created any more).
 */
export function presetForRecord(label: string, value: string, login: string): RecordPreset | null {
  if (label === AT_LABEL) {
    const id = atPresetFor(value);
    return txtPreset(id)!.parse(value, { podName: '' }).ok ? { preset: id } : null;
  }
  const dkim = /^(.+)\._domainkey$/.exec(label);
  if (dkim) {
    const selector = dkim[1];
    return isDkimSelector(selector) && txtPreset('dkim')!.parse(value, { podName: '' }).ok ? { preset: 'dkim', selector } : null;
  }
  const preset = TXT_PRESETS.find((p) => p.where === 'sub' && p.id !== 'dkim' && p.name({ login }) === label);
  if (preset && !(preset.id === 'ghpages' && !login) && preset.parse(value, { podName: '' }).ok) return { preset: preset.id };
  return customRecord(label, value);
}

/**
 * One stored TXT value with the preset it was made with. `name` is relative to the pod ('@' is the pod name itself).
 * `preset` is null for a name and value no preset makes and the custom rules refuse (they can't be created any more);
 * `selector` for DKIM keys.
 */
export type MyTxtRow = { preset: TxtPresetId | null; name: string; value: string; selector?: DkimSelector };

/**
 * The pod's TXT values in stored order, each with its preset (matched with the owner's GitHub login for GitHub Pages). A
 * value reads as a preset only where sending it back as that preset works: a preset that needs A records only on a pod
 * with A records, and a preset that holds one value only for the first matching value at its name. The others read as
 * custom records, so an edit never trips "Only one … record" or "needs A records".
 */
export function txtRows(records: PodRecords, login: string): MyTxtRow[] {
  const hasA = !!records[AT_LABEL]?.A?.length;
  return Object.entries(records).flatMap(([name, set]) => {
    const claimed = new Set<TxtPresetId>();
    return (set.TXT ?? []).map((value): MyTxtRow => {
      let p = presetForRecord(name, value, login);
      const preset = p && txtPreset(p.preset)!;
      if (preset?.needs === 'a' && !hasA) p = customRecord(name, value);
      else if (preset && !preset.multi) {
        if (claimed.has(preset.id)) p = customRecord(name, value);
        else claimed.add(preset.id);
      }
      return p ? { ...p, name, value } : { preset: null, name, value };
    });
  });
}

/**
 * Shared verification sets (`_vercel.podu.dev`, see shared-presets.ts) as picker entries, so the UI can list them next
 * to the pod presets. They use their own API (/api/pods/<name>/shared-txt), never the pod's TXT list.
 */
export type SharedVerifyPreset = { id: `${string}-shared`; sharedId: string; title: string; name: string; valueHint: string };
export const SHARED_VERIFY_PRESETS: readonly SharedVerifyPreset[] = SHARED_PRESETS.map((p) => ({
  id: `${p.id}-shared` as const,
  sharedId: p.id,
  title: p.title,
  name: `${p.label}.podu.dev`,
  valueHint: `The value ${p.title} shows`,
}));
