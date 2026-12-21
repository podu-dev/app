import type { RecordSet } from '@/lib/pods/records';
import type { JournalRow } from './journal';
import { assertNotProtected, DEFAULT_ZONE, isProtectedName, isSharedLabel } from './protected';
import { DnsError } from './types';

/** A set found in the zone. `podId` is null when it is untagged or its tag is not ours to trust. */
export type ExistingSet = {
  relativeName: string;
  /** Any Azure type (SOA, SRV, CAA, an untagged MX...), so foreign sets at a needed name are never missed. */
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

/** Every set must be the pod's own name or a label under it. Throws before any write. */
export function assertInScope(podName: string, sets: RecordSet[]) {
  const pod = lc(podName);
  if (!pod || sets.some((s) => !inPodScope(lc(s.relativeName), pod))) throw new DnsError('Record outside pod scope', false);
}

/**
 * Pure planner shared by the Azure provider and the fake. Throws before anything is written if any
 * needed name is held by another pod or by an untagged record. Deletes come first, then puts.
 * Names compare case-insensitively (DNS names do).
 */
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

// ---------------------------------------------------------------------------------------------------------------
// Journal-based ownership (Spaceship: records carry no tags, so the `dns_records` journal is the only proof).
// ---------------------------------------------------------------------------------------------------------------

/**
 * One record as listed from the zone, in canonical form (see `canonicalValue`). `type` may be any type the zone
 * holds (SOA, ALIAS, SRV...): those are always foreign. `system` marks a record Spaceship manages itself (a
 * product or personal-nameserver group): never Podu's, whatever the journal says.
 */
export type ZoneRecord = { type: string; name: string; value: string; system?: boolean };
export type RecordApplyPlan<Z extends ZoneRecord> = { deletes: Z[]; puts: JournalRow[]; dropRows: JournalRow[] };
export type RecordDeletePlan<Z extends ZoneRecord> = { deletes: Z[]; dropRows: JournalRow[] };

const MX_RE = /^\s*(\d{1,5})\s+(\S+)\s*$/;
const host = (v: string) => v.trim().toLowerCase().replace(/\.$/, '');

/** Relative record name: trimmed, lower case, no trailing dot. */
export const canonicalName = host;

/** MX value "<pref> <host>" split, or null when it is not one. */
export function parseMx(value: string): { preference: number; exchange: string } | null {
  const m = MX_RE.exec(value);
  if (!m || Number(m[1]) > 65535) return null;
  return { preference: Number(m[1]), exchange: host(m[2]) };
}

/**
 * The one form used to compare zone, journal and desired values: TXT unchanged (its case and spacing are data);
 * MX "<pref> <host>"; every other type a host or address, trimmed, lower case, without a trailing dot.
 */
export function canonicalValue(type: string, value: string): string {
  const t = type.toUpperCase();
  if (t === 'TXT') return value;
  if (t === 'MX') {
    const mx = parseMx(value);
    return mx ? `${mx.preference} ${mx.exchange}` : host(value);
  }
  return host(value);
}

/** Identity of a record across zone, journal and desired sets. */
export const recordKey = (r: { type: string; name: string; value: string }) =>
  `${r.type.toUpperCase()}/${canonicalName(r.name)}/${canonicalValue(r.type, r.value)}`;

const canonicalRow = (podId: number, type: RecordSet['type'], name: string, value: string): JournalRow =>
  ({ podId, type, name: canonicalName(name), value: canonicalValue(type, value) });

/** The journal row of a zone record written by this pod. */
const rowOf = (podId: number, r: ZoneRecord): JournalRow => canonicalRow(podId, r.type.toUpperCase() as RecordSet['type'], r.name, r.value);

/** journal key → pod id. */
export const ownerIndex = (journal: JournalRow[]) => new Map(journal.map((r) => [recordKey(r), r.podId] as const));

/** The pod that wrote this zone record, or null when it is foreign (unjournaled, a type Podu never writes, or system). */
export function ownerOf(r: ZoneRecord, owners: Map<string, number>): number | null {
  if (r.system || !OURS.has(r.type.toUpperCase())) return null;
  return owners.get(recordKey(r)) ?? null;
}

/**
 * Group zone records into (name, type) sets for `planApply`. A set is managed by pod P only when every record in
 * it is journaled to P. Any unjournaled record makes it unmanaged (foreign); records journaled to more than one
 * pod make it managed by nobody (podId null), which `planApply` refuses as "held by another pod".
 */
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

/** The canonical records a pod wants, one per value; throws on a malformed set before anything is written. */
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

/**
 * Record-level plan for one pod against the zone and the journal. Every refusal (protected name, scope, foreign or
 * other-pod record at a needed name, a desired record journaled to another pod) throws here, before any write.
 * deletes: zone records journaled to this pod in its scope that are not desired (sent before the puts, so a CNAME
 * is cleared before a different CNAME or other data is added). puts: every desired record. dropRows: the journal rows
 * of exactly the deleted records, to remove once the DELETE succeeds. Rows of unlisted records are never dropped
 * here: a listing is not proof of absence.
 */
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

/**
 * Every listed zone record journaled to the pod (guarded), and the journal rows of exactly those records. A row whose
 * record is not listed is kept: a listing is not proof of absence. The sync drops such rows after a second listing.
 */
export function planRecordDelete<Z extends ZoneRecord>(podId: number, zone: Z[], journal: JournalRow[], zoneName: string = DEFAULT_ZONE): RecordDeletePlan<Z> {
  const owners = ownerIndex(journal);
  const deletes = zone.filter((r) => ownerOf(r, owners) === podId);
  for (const d of deletes) assertNotProtected(d.name, zoneName);
  return { deletes, dropRows: deletes.map((d) => rowOf(podId, d)) };
}

// ---------------------------------------------------------------------------------------------------------------
// Sync: pure.
// ---------------------------------------------------------------------------------------------------------------

/** Most records plus journal rows one sync run may delete. Above it the run changes nothing (the caller alerts the owner). */
export const SYNC_DELETE_CAP = 20;
/**
 * Pod statuses whose records should be live. `suspended` keeps nothing; `deleting` counts as gone. A `reserved` pod's
 * records are its `_x` TXT names only (often none), which stay published until it is pointed.
 */
const LIVE = new Set(['reserved', 'pending', 'active', 'broken']);

export type DesiredPod = { name: string; sets: RecordSet[]; status: string };
export type SyncInput = { desired: Map<number, DesiredPod>; zone: ZoneRecord[]; journal: JournalRow[] };
export type SyncPlan = {
  /** Pods (ascending id) with a desired record missing from the zone. Never suspended or deleting pods. */
  reapply: number[];
  /** Zone records journaled to a gone, deleting or suspended pod, or no longer desired by their pod. */
  deletes: JournalRow[];
  /** Journal rows whose record is neither in the zone nor desired. Drop only after a second listing confirms (applySyncPlan). */
  dropJournal: JournalRow[];
  /** Unjournaled zone sets inside a pod's scope: reported, never touched. */
  foreign: { name: string; type: string }[];
  /** More than SYNC_DELETE_CAP deletes + drops, or an empty listing with a non-empty journal: deletes and dropJournal are then empty. */
  capped: boolean;
  /** Only when capped: how many deletes and journal drops the plan held back (for the owner's alert). */
  capCounts?: { deletes: number; drops: number };
};

export function planSync(input: SyncInput, zoneName: string = DEFAULT_ZONE): SyncPlan {
  // Shared verification sets (`_vercel`) are reconciled by their own path (syncSharedTxt), never here.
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

  // Over the cap something is wrong (a partial listing, a bad journal): change nothing, not even the journal. An
  // empty listing while the journal holds rows is the same anomaly (a glitched GET must never drop the journal).
  const capped = deletes.length + dropJournal.length > SYNC_DELETE_CAP || (zone.length === 0 && journal.length > 0);
  if (!capped) return { reapply, deletes, dropJournal, foreign, capped };
  return { reapply, deletes: [], dropJournal: [], foreign, capped, capCounts: { deletes: deletes.length, drops: dropJournal.length } };
}
