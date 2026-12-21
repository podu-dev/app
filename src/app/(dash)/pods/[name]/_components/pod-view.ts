import type { MyPod, MyTxtRow } from '@/lib/pods/queries';
import { DKIM_LABEL_RE, isEmailTxtEntry, TARGET_HOST_IDS, type ClaimTarget, type DkimCnameEntry, type MxEntry, type PodRecords, type TxtEntry } from '@/lib/pods/records';
import { AT_LABEL, isDkimSelector, txtPreset } from '@/lib/pods/txt-presets';
import type { RecordRow } from '@/lib/pods/record-rows';

export type TargetHost = ClaimTarget['host'];
/** One TXT record in the PATCH body: a preset and a value (and a DKIM selector, or a custom record's name). */
export type TxtItem = TxtEntry;
export type DkimCnameItem = DkimCnameEntry;
export type MxItem = MxEntry;
export type { RecordRow };

export const HOST_LABEL: Record<string, string> = {
  vercel: 'Vercel',
  netlify: 'Netlify',
  ghpages: 'GitHub Pages',
  render: 'Render',
  cfpages: 'Cloudflare Pages',
  railway: 'Railway',
  flyio: 'Fly.io',
  codeberg: 'Codeberg Pages',
  hashnode: 'Hashnode',
  surge: 'Surge',
  azureswa: 'Azure Static Web Apps',
  heroku: 'Heroku',
  digitalocean: 'DigitalOcean App Platform',
  gitlab: 'GitLab Pages',
  other: 'Other host',
  server: 'Your own server',
  ns: 'Own nameservers',
};

export const TARGET_HOSTS: TargetHost[] = [...TARGET_HOST_IDS];

export const isTargetHost = (h: string | null): h is TargetHost => h !== null && (TARGET_HOSTS as string[]).includes(h);

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const claimedOn = (iso: string) => DATE.format(new Date(iso));

/** What the pod points at now: its CNAME, or its IPv4 addresses ("a, b"). Empty for a delegated (NS) pod. */
export function currentTarget(records: PodRecords): string {
  const at = records['@'] ?? {};
  return at.CNAME ?? (at.A ?? []).join(', ');
}

/** The pod's approved MX records, shown in the email panel and used to check an edit (a kept MX list needs A records). */
export function currentMx(records: PodRecords): MxItem[] {
  return (records['@']?.MX ?? []).map((m) => ({ priority: m.priority, host: m.host }));
}

/** One stored TXT row in the PATCH body shape: a custom record with its name, a DKIM key with its selector. Null when no preset makes it. */
export function txtItemOf(r: MyTxtRow): TxtItem | null {
  if (!r.preset) return null;
  if (r.preset === 'custom') return { preset: r.preset, name: r.name, value: r.value };
  return r.selector ? { preset: r.preset, value: r.value, selector: r.selector } : { preset: r.preset, value: r.value };
}

/**
 * Every TXT value on the pod in the PATCH body shape (preset form), in stored order. PATCH replaces the whole list, so
 * leaving any of them out would delete it. A custom record goes back with its name. A stored value no preset makes
 * (preset null) can't be sent back; an identical value at the same name is listed once.
 */
export function currentTxt(rows: readonly MyTxtRow[]): TxtItem[] {
  const seen = new Set<string>();
  return rows.flatMap((r): TxtItem[] => {
    // DNS holds a value once per name: a stored copy is listed (and sent back) once.
    const key = `${r.name}\n${r.value}`;
    const item = txtItemOf(r);
    if (!item || seen.has(key)) return [];
    seen.add(key);
    return [item];
  });
}

const DKIM_SUFFIX = '._domainkey';

/** DKIM keys published as a CNAME (`<selector>._domainkey` → host), in the PATCH body shape. */
export function currentDkimCname(records: PodRecords): DkimCnameItem[] {
  return Object.entries(records).flatMap(([label, set]) => {
    if (!DKIM_LABEL_RE.test(label) || set.CNAME === undefined) return [];
    const selector = label.slice(0, -DKIM_SUFFIX.length);
    return isDkimSelector(selector) ? [{ selector, target: set.CNAME }] : [];
  });
}

/** What an edit sends to keep the pod's TXT and DKIM CNAME records as they are. `dkimCname` only when there is one. */
export type EditKeep = { txt: TxtItem[]; dkimCname?: DkimCnameItem[] };

/** The keep lists of a pod: its TXT rows (preset form) and its DKIM CNAMEs. */
export function currentEdit(pod: Pick<MyPod, 'records' | 'txt'>): EditKeep {
  const dkimCname = currentDkimCname(pod.records);
  const txt = currentTxt(pod.txt);
  return dkimCname.length ? { txt, dkimCname } : { txt };
}

/**
 * True for an entry the email authentication form edits: SPF, DMARC or a DKIM key (presets that need approved MX).
 * Custom email records (mail-policy names) are not, so that form keeps them; they still go with MX (isEmailTxtEntry).
 */
export const isEmailAuthTxt = (t: Pick<TxtItem, 'preset'>): boolean => txtPreset(t.preset)?.needs === 'mx';

/** The keep lists without the email records (what is left when the pod's MX records go), custom ones included. */
export const withoutEmailAuthKeep = (keep: EditKeep): EditKeep => ({ txt: keep.txt.filter((t) => !isEmailTxtEntry(t)) });

/** True when the pod has email records (SPF, DMARC, DKIM, mail-policy names), which go when its MX records go. */
export function hasEmailAuth(pod: Pick<MyPod, 'records' | 'txt'>): boolean {
  const keep = currentEdit(pod);
  return keep.txt.some(isEmailTxtEntry) || !!keep.dkimCname?.length;
}

/** A record name as the full address: the pod name itself for '@'. */
export const fullTxtName = (label: string, pod: string) => (label === AT_LABEL ? `${pod}.podu.dev` : `${label}.${pod}.podu.dev`);
