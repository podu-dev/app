import type { MyPod, MyTxtRow } from '@/lib/pods/queries';
import { DKIM_LABEL_RE, isEmailTxtEntry, TARGET_HOST_IDS, type ClaimTarget, type DkimCnameEntry, type MxEntry, type PodRecords, type TxtEntry } from '@/lib/pods/records';
import { AT_LABEL, isDkimSelector, txtPreset } from '@/lib/pods/txt-presets';
import type { RecordRow } from '@/lib/pods/record-rows';

export type TargetHost = ClaimTarget['host'];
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

export function currentTarget(records: PodRecords): string {
  const at = records['@'] ?? {};
  return at.CNAME ?? (at.A ?? []).join(', ');
}

export function currentMx(records: PodRecords): MxItem[] {
  return (records['@']?.MX ?? []).map((m) => ({ priority: m.priority, host: m.host }));
}

export function txtItemOf(r: MyTxtRow): TxtItem | null {
  if (!r.preset) return null;
  if (r.preset === 'custom') return { preset: r.preset, name: r.name, value: r.value };
  return r.selector ? { preset: r.preset, value: r.value, selector: r.selector } : { preset: r.preset, value: r.value };
}

export function currentTxt(rows: readonly MyTxtRow[]): TxtItem[] {
  const seen = new Set<string>();
  return rows.flatMap((r): TxtItem[] => {
    const key = `${r.name}\n${r.value}`;
    const item = txtItemOf(r);
    if (!item || seen.has(key)) return [];
    seen.add(key);
    return [item];
  });
}

const DKIM_SUFFIX = '._domainkey';

export function currentDkimCname(records: PodRecords): DkimCnameItem[] {
  return Object.entries(records).flatMap(([label, set]) => {
    if (!DKIM_LABEL_RE.test(label) || set.CNAME === undefined) return [];
    const selector = label.slice(0, -DKIM_SUFFIX.length);
    return isDkimSelector(selector) ? [{ selector, target: set.CNAME }] : [];
  });
}

export type EditKeep = { txt: TxtItem[]; dkimCname?: DkimCnameItem[] };

export function currentEdit(pod: Pick<MyPod, 'records' | 'txt'>): EditKeep {
  const dkimCname = currentDkimCname(pod.records);
  const txt = currentTxt(pod.txt);
  return dkimCname.length ? { txt, dkimCname } : { txt };
}

export const isEmailAuthTxt = (t: Pick<TxtItem, 'preset'>): boolean => txtPreset(t.preset)?.needs === 'mx';

export const withoutEmailAuthKeep = (keep: EditKeep): EditKeep => ({ txt: keep.txt.filter((t) => !isEmailTxtEntry(t)) });

export function hasEmailAuth(pod: Pick<MyPod, 'records' | 'txt'>): boolean {
  const keep = currentEdit(pod);
  return keep.txt.some(isEmailTxtEntry) || !!keep.dkimCname?.length;
}

export const fullTxtName = (label: string, pod: string) => (label === AT_LABEL ? `${pod}.podu.dev` : `${label}.${pod}.podu.dev`);
