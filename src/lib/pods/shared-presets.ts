export const SHARED_TXT_PER_POD = 2;
export const SHARED_TXT_TTL_DAYS = 14;
export const SHARED_TXT_MAX_VALUES = 20;
export const SHARED_TXT_MAX_CHARS = 4000;
export const SHARED_TXT_VALUE_MAX = 320;
export const SHARED_TXT_CHANGES_PER_HOUR = 10;
export const sharedBusyMessage = (title: string) => `${title} verification is busy right now. Try again in a day.`;

const ZONE = 'podu.dev';
const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export type SharedParse = { ok: true; value: string; domain: string } | { ok: false; error: string };

export type SharedPreset = {
  id: string;
  label: string;
  title: string;
  parse: (raw: string, podName: string) => SharedParse;
};

export function domainBelongsToPod(domain: string, podName: string, zone: string = ZONE): boolean {
  if (domain.length > 253) return false;
  const labels = domain.split('.');
  if (!labels.every((l) => LABEL_RE.test(l))) return false;
  const own = [...podName.split('.'), ...zone.split('.')];
  if (labels.length < own.length) return false;
  const tail = labels.slice(labels.length - own.length);
  return tail.every((l, i) => l === own[i]);
}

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

export const SHARED_LABELS: ReadonlySet<string> = new Set(SHARED_PRESETS.map((p) => p.label));
