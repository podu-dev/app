import type { RecordSet } from '@/lib/pods/records';
import type { JournalRow } from './journal';
import { assertNotProtected, DEFAULT_ZONE, isProtectedName, isSharedLabel } from './protected';
import { DnsError } from './types';

export type ExistingSet = {
  relativeName: string;
  type: string;
  managed: boolean;
  podId: number | null;
};
export type SetKey = { relativeName: string; type: RecordSet['type'] };
export type ApplyPlan = { deletes: SetKey[]; puts: RecordSet[] };

const OURS = new Set<string>(['CNAME', 'A', 'MX', 'TXT', 'NS']);
const isOurs = (e: ExistingSet): e is ExistingSet & SetKey => OURS.has(e.type);
const key = (s: { relativeName: string; type: string }) => `${s.type}/${s.relativeName}`;
export const inPodScope = (name: string, podName: string) => name === podName || name.endsWith('.' + podName);

const lc = (s: string) => s.toLowerCase();

export function assertInScope(podName: string, sets: RecordSet[]) {
  const pod = lc(podName);
  if (!pod || sets.some((s) => !inPodScope(lc(s.relativeName), pod))) throw new DnsError('Record outside pod scope', false);
}

export function planApply(podId: number, podName: string, sets: RecordSet[], existing: ExistingSet[], zone: string = DEFAULT_ZONE): ApplyPlan {
  assertNotProtected(podName, zone);
  for (const s of sets) assertNotProtected(s.relativeName, zone);
  assertInScope(podName, sets);
  const pod = lc(podName);
  const seen = new Set<string>();
  for (const s of sets) {
    const k = key({ relativeName: lc(s.relativeName), type: s.type });
    if (seen.has(k)) throw new DnsError('Duplicate record set in request', false);
    seen.add(k);
  }
  const scoped = existing.filter((e) => inPodScope(lc(e.relativeName), pod));
  const needed = new Set(sets.map((s) => lc(s.relativeName)));
  for (const e of scoped) {
    if (!needed.has(lc(e.relativeName))) continue;
    if (!e.managed) throw new DnsError('Name is held by a record Podu does not manage', false);
    if (e.podId !== podId) throw new DnsError('Name is held by another pod', false);
  }
  const deletes = scoped
    .filter(isOurs)
    .filter((e) => e.managed && e.podId === podId && !seen.has(key({ relativeName: lc(e.relativeName), type: e.type })))
    .map(({ relativeName, type }) => ({ relativeName, type }));
  for (const d of deletes) assertNotProtected(d.relativeName, zone);
  return { deletes, puts: sets };
}

export function planDelete(podId: number, existing: ExistingSet[], zone: string = DEFAULT_ZONE): SetKey[] {
  const deletes = existing.filter(isOurs).filter((e) => e.managed && e.podId === podId).map(({ relativeName, type }) => ({ relativeName, type }));
  for (const d of deletes) assertNotProtected(d.relativeName, zone);
  return deletes;
}

export type ZoneRecord = { type: string; name: string; value: string; system?: boolean };
export type RecordApplyPlan<Z extends ZoneRecord> = { deletes: Z[]; puts: JournalRow[]; dropRows: JournalRow[] };
export type RecordDeletePlan<Z extends ZoneRecord> = { deletes: Z[]; dropRows: JournalRow[] };

const MX_RE = /^\s*(\d{1,5})\s+(\S+)\s*$/;
const host = (v: string) => v.trim().toLowerCase().replace(/\.$/, '');

export const canonicalName = host;

export function parseMx(value: string): { preference: number; exchange: string } | null {
  const m = MX_RE.exec(value);
  if (!m || Number(m[1]) > 65535) return null;
  return { preference: Number(m[1]), exchange: host(m[2]) };
}

export function canonicalValue(type: string, value: string): string {
  const t = type.toUpperCase();
  if (t === 'TXT') return value;
  if (t === 'MX') {
    const mx = parseMx(value);
    return mx ? `${mx.preference} ${mx.exchange}` : host(value);
  }
  return host(value);
}

export const recordKey = (r: { type: string; name: string; value: string }) =>
  `${r.type.toUpperCase()}/${canonicalName(r.name)}/${canonicalValue(r.type, r.value)}`;

const canonicalRow = (podId: number, type: RecordSet['type'], name: string, value: string): JournalRow =>
  ({ podId, type, name: canonicalName(name), value: canonicalValue(type, value) });

const rowOf = (podId: number, r: ZoneRecord): JournalRow => canonicalRow(podId, r.type.toUpperCase() as RecordSet['type'], r.name, r.value);

export const ownerIndex = (journal: JournalRow[]) => new Map(journal.map((r) => [recordKey(r), r.podId] as const));

export function ownerOf(r: ZoneRecord, owners: Map<string, number>): number | null {
  if (r.system || !OURS.has(r.type.toUpperCase())) return null;
  return owners.get(recordKey(r)) ?? null;
}

export function journalSets(zone: ZoneRecord[], owners: Map<string, number>): ExistingSet[] {
  const sets = new Map<string, ExistingSet>();
  for (const r of zone) {
    const relativeName = canonicalName(r.name);
    const type = r.type.toUpperCase();
    const owner = ownerOf(r, owners);
    const k = key({ relativeName, type });
    const prev = sets.get(k);
    if (!prev) {
      sets.set(k, { relativeName, type, managed: owner !== null, podId: owner });
      continue;
    }
    if (owner === null) sets.set(k, { ...prev, managed: false, podId: null });
    else if (prev.managed && prev.podId !== owner) sets.set(k, { ...prev, podId: null });
  }
  return [...sets.values()];
}

export function desiredRecords(podId: number, sets: RecordSet[]): JournalRow[] {
  const out = new Map<string, JournalRow>();
  for (const s of sets) {
    if (!OURS.has(s.type) || !s.values.length || (s.type === 'CNAME' && s.values.length !== 1)) throw new DnsError('Invalid record set', false);
    for (const v of s.values) {
      if (typeof v !== 'string' || v.trim() === '' || (s.type === 'MX' && !parseMx(v))) throw new DnsError('Invalid record set', false);
      const row = canonicalRow(podId, s.type, s.relativeName, v);
      out.set(recordKey(row), row);
    }
  }
  return [...out.values()];
}

export function planRecordApply<Z extends ZoneRecord>(
  podId: number, podName: string, sets: RecordSet[], zone: Z[], journal: JournalRow[], zoneName: string = DEFAULT_ZONE,
): RecordApplyPlan<Z> {
  const owners = ownerIndex(journal);
  planApply(podId, podName, sets, journalSets(zone, owners), zoneName);
  const puts = desiredRecords(podId, sets);
  for (const p of puts) {
    const owner = owners.get(recordKey(p));
    if (owner !== undefined && owner !== podId) throw new DnsError('Name is held by another pod', false);
  }
  const wanted = new Set(puts.map(recordKey));
  const pod = canonicalName(podName);
  const deletes = zone.filter((r) => ownerOf(r, owners) === podId && inPodScope(canonicalName(r.name), pod) && !wanted.has(recordKey(r)));
  for (const d of deletes) assertNotProtected(d.name, zoneName);
  return { deletes, puts, dropRows: deletes.map((d) => rowOf(podId, d)) };
}

export function planRecordDelete<Z extends ZoneRecord>(podId: number, zone: Z[], journal: JournalRow[], zoneName: string = DEFAULT_ZONE): RecordDeletePlan<Z> {
  const owners = ownerIndex(journal);
  const deletes = zone.filter((r) => ownerOf(r, owners) === podId);
  for (const d of deletes) assertNotProtected(d.name, zoneName);
  return { deletes, dropRows: deletes.map((d) => rowOf(podId, d)) };
}

export const SYNC_DELETE_CAP = 20;
const LIVE = new Set(['reserved', 'pending', 'active', 'broken']);

export type DesiredPod = { name: string; sets: RecordSet[]; status: string };
export type SyncInput = { desired: Map<number, DesiredPod>; zone: ZoneRecord[]; journal: JournalRow[] };
export type SyncPlan = {
  reapply: number[];
  deletes: JournalRow[];
  dropJournal: JournalRow[];
  foreign: { name: string; type: string }[];
  capped: boolean;
  capCounts?: { deletes: number; drops: number };
};

export function planSync(input: SyncInput, zoneName: string = DEFAULT_ZONE): SyncPlan {
  const zone = input.zone.filter((r) => !isSharedLabel(r.name));
  const journal = input.journal.filter((r) => !isSharedLabel(r.name));
  const owners = ownerIndex(journal);
  const inZone = new Set(zone.map(recordKey));
  const wanted = new Map<number, Set<string>>();
  const reapply: number[] = [];
  for (const [podId, pod] of input.desired) {
    if (!LIVE.has(pod.status)) continue;
    const keys = new Set<string>();
    for (const s of pod.sets) for (const v of s.values) keys.add(recordKey({ type: s.type, name: s.relativeName, value: v }));
    wanted.set(podId, keys);
    if ([...keys].some((k) => !inZone.has(k))) reapply.push(podId);
  }
  reapply.sort((a, b) => a - b);
  const isWanted = (podId: number, k: string) => wanted.get(podId)?.has(k) ?? false;

  const deletes: JournalRow[] = [];
  const seen = new Set<string>();
  for (const r of zone) {
    const owner = ownerOf(r, owners);
    const k = recordKey(r);
    if (owner === null || seen.has(k) || isWanted(owner, k) || isProtectedName(r.name, zoneName)) continue;
    seen.add(k);
    deletes.push(rowOf(owner, r));
  }
  const dropJournal = journal.filter((r) => !inZone.has(recordKey(r)) && !isWanted(r.podId, recordKey(r))).map((r) => ({ ...r }));

  const podNames = [...input.desired.values()].map((p) => canonicalName(p.name));
  const foreign: { name: string; type: string }[] = [];
  const reported = new Set<string>();
  for (const r of zone) {
    const name = canonicalName(r.name);
    const type = r.type.toUpperCase();
    if (ownerOf(r, owners) !== null || !podNames.some((p) => inPodScope(name, p)) || reported.has(`${type}/${name}`)) continue;
    reported.add(`${type}/${name}`);
    foreign.push({ name, type });
  }

  const capped = deletes.length + dropJournal.length > SYNC_DELETE_CAP || (zone.length === 0 && journal.length > 0);
  if (!capped) return { reapply, deletes, dropJournal, foreign, capped };
  return { reapply, deletes: [], dropJournal: [], foreign, capped, capCounts: { deletes: deletes.length, drops: dropJournal.length } };
}
