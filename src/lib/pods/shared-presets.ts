/**
 * Parent verification presets: hosts that check a TXT value at a fixed name on the zone parent (`_vercel.podu.dev`),
 * which no pod owns, and put the verified domain inside the value. Podu publishes such a value only when that domain
 * is the user's own pod or a name under it. Plain constants and pure functions (no server imports), so the claim form
 * can use them too. Only Vercel ships: no other host found that verifies at the parent with the domain in the value.
 */

/** Values one pod may hold at one shared name. */
export const SHARED_TXT_PER_POD = 2;
/** Days a value stays published. Vercel: "You can remove the record after verification is complete." */
export const SHARED_TXT_TTL_DAYS = 14;
/** Live values at one shared name. */
export const SHARED_TXT_MAX_VALUES = 20;
/**
 * Characters of all live values at one shared name. Azure DNS allows 4,096 characters per TXT record set across all
 * its records (https://learn.microsoft.com/en-us/azure/dns/dns-zones-records); a margin is kept.
 */
export const SHARED_TXT_MAX_CHARS = 4000;
/** Longest value accepted from a user (a 253-character domain plus the prefix and token fits). */
export const SHARED_TXT_VALUE_MAX = 320;
/** Adds and removals of shared values one user may make per hour (each one rewrites the shared set in DNS). */
export const SHARED_TXT_CHANGES_PER_HOUR = 10;
export const sharedBusyMessage = (title: string) => `${title} verification is busy right now. Try again in a day.`;

const ZONE = 'podu.dev';
const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export type SharedParse = { ok: true; value: string; domain: string } | { ok: false; error: string };

export type SharedPreset = {
  id: string;
  /** Relative name of the shared TXT set in the zone. */
  label: string;
  /** Host name shown to users. */
  title: string;
  /** Checks a pasted value for this pod and returns it in stored (canonical) form. */
  parse: (raw: string, podName: string) => SharedParse;
};

/**
 * True when `domain` is the pod's own name or a name under it, compared label by label: `evilalice.podu.dev`,
 * `alice.podu.dev.evil.com` and `alice-podu.dev` never belong to pod `alice`. Rejects empty labels, a trailing dot,
 * and labels that are not plain letters, digits and inner hyphens. Punycode is compared literally.
 */
export function domainBelongsToPod(domain: string, podName: string, zone: string = ZONE): boolean {
  if (domain.length > 253) return false;
  const labels = domain.split('.');
  if (!labels.every((l) => LABEL_RE.test(l))) return false;
  const own = [...podName.split('.'), ...zone.split('.')];
  if (labels.length < own.length) return false;
  const tail = labels.slice(labels.length - own.length);
  return tail.every((l, i) => l === own[i]);
}

// Vercel's value is `vc-domain-verify=<the domain being added>,<token>`. The official page shows `vc-domain-verify=...`
// and says the record "is always created at `_vercel` on the apex domain"
// (https://vercel.com/docs/domains/working-with-domains/add-a-domain); the full shape with the domain is from Vercel's
// own prompt quoted on its community forum
// (https://community.vercel.com/t/vercel-incorrectly-asks-for-vercel-qd-je-when-i-own-instafetch-qd-je/48608).
// The whole value is stored lower case: the prefix and domain are case-insensitive and the token is hex.
const VERCEL_RE = /^vc-domain-verify=([a-z0-9.-]+),([a-z0-9]+)$/;

function parseVercel(raw: string, podName: string): SharedParse {
  const pod = podName.trim().toLowerCase();
  const example = `vc-domain-verify=${pod}.${ZONE},1a2b3c4d5e6f7a8b9c0d`;
  const shape = `Copy the whole value Vercel shows; it names your pod, like ${example}.`;
  if (typeof raw !== 'string' || raw.length > SHARED_TXT_VALUE_MAX) return { ok: false, error: shape };
  const value = raw.trim().toLowerCase();
  const m = VERCEL_RE.exec(value);
  if (!m) return { ok: false, error: shape };
  const domain = m[1];
  if (!domainBelongsToPod(domain, pod)) {
    return { ok: false, error: `That value is for another domain. Here it must be for ${pod}.${ZONE} or a name under it.` };
  }
  return { ok: true, value, domain };
}

export const SHARED_PRESETS: readonly SharedPreset[] = [{ id: 'vercel', label: '_vercel', title: 'Vercel', parse: parseVercel }];

export const SHARED_PRESET_IDS = SHARED_PRESETS.map((p) => p.id);

export const sharedPreset = (id: string): SharedPreset | undefined => SHARED_PRESETS.find((p) => p.id === id);
export const sharedPresetForLabel = (label: string): SharedPreset | undefined => SHARED_PRESETS.find((p) => p.label === label);

/** Relative names written only by the shared-set path, never by a pod. */
export const SHARED_LABELS: ReadonlySet<string> = new Set(SHARED_PRESETS.map((p) => p.label));
