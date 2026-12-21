import { and, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { dnsRecords } from '@/db/schema';
import type { Db } from '@/db/client';
import type { RecordSet } from '@/lib/pods/records';
import { DnsError } from './types';

/**
 * One record Podu wrote to the zone. The journal is the only proof of ownership (Spaceship has no tags).
 * `writtenAt` is set by the journal on every read (the last time the row was recorded); it is ignored on input.
 */
export type JournalRow = { podId: number; type: RecordSet['type']; name: string; value: string; writtenAt?: Date };
type RecordKey = Pick<JournalRow, 'type' | 'name' | 'value'>;

/** `clock` stamps `writtenAt` (default: the app clock). Tests inject a fake one; it must match the provider's. */
export type JournalOptions = { clock?: () => Date };

export interface DnsJournal {
  all(): Promise<JournalRow[]>;
  forPod(podId: number): Promise<JournalRow[]>;
  /**
   * Upsert on (type, name, value). A row the same pod already holds gets a fresh `writtenAt` (it was re-asserted).
   * Throws DnsError('Name is held by another pod') and writes nothing on a conflict.
   */
  record(rows: JournalRow[]): Promise<void>;
  /** Delete the matching rows; missing rows are ignored. */
  drop(rows: RecordKey[]): Promise<void>;
  /** Delete the matching rows written strictly before `before`; newer and missing rows are kept. Returns how many went. */
  dropIfOlder(rows: RecordKey[], before: Date): Promise<number>;
}

/** Identity of a record: type upper case, name lower case, value lower case except TXT (whose case is data). */
export function journalKey(r: { type: string; name: string; value: string }): string {
  const type = r.type.toUpperCase();
  const value = type === 'TXT' ? r.value : r.value.toLowerCase();
  return `${type}/${r.name.toLowerCase()}/${value}`;
}

/** Stored form of a key: name lower case; value lower case unless TXT. Drops any other field. */
function keyOf(r: RecordKey): RecordKey {
  return { type: r.type, name: r.name.toLowerCase(), value: r.type === 'TXT' ? r.value : r.value.toLowerCase() };
}
/** Stored form of an incoming row, without `writtenAt` (the journal stamps it). */
const rowOf = (r: JournalRow): JournalRow => ({ podId: r.podId, ...keyOf(r) });

const heldByAnotherPod = () => new DnsError('Name is held by another pod', false);
const defaultClock = () => new Date();

/**
 * Incoming rows in stored form, one per key, after checking each against the existing rows and the rest of the
 * batch. Throws on any key another pod holds; the caller then writes nothing.
 */
function checkedRows(incoming: JournalRow[], existing: JournalRow[]): JournalRow[] {
  const owners = new Map(existing.map((r) => [journalKey(r), r.podId]));
  const out = new Map<string, JournalRow>();
  for (const row of incoming.map(rowOf)) {
    const key = journalKey(row);
    const owner = owners.get(key) ?? out.get(key)?.podId;
    if (owner !== undefined && owner !== row.podId) throw heldByAnotherPod();
    out.set(key, row);
  }
  return [...out.values()];
}

export class MemoryJournal implements DnsJournal {
  rows: JournalRow[] = [];
  private readonly clock: () => Date;

  constructor(options: JournalOptions = {}) {
    this.clock = options.clock ?? defaultClock;
  }

  private static copy(r: JournalRow): JournalRow {
    return r.writtenAt ? { ...r, writtenAt: new Date(r.writtenAt) } : { ...r };
  }

  async all(): Promise<JournalRow[]> {
    return this.rows.map(MemoryJournal.copy);
  }

  async forPod(podId: number): Promise<JournalRow[]> {
    return this.rows.filter((r) => r.podId === podId).map(MemoryJournal.copy);
  }

  async record(rows: JournalRow[]): Promise<void> {
    if (rows.length === 0) return;
    const checked = checkedRows(rows, this.rows);
    const at = this.clock();
    const byKey = new Map(this.rows.map((r) => [journalKey(r), r]));
    for (const row of checked) {
      const held = byKey.get(journalKey(row));
      if (held) held.writtenAt = new Date(at);
      else this.rows.push({ ...row, writtenAt: new Date(at) });
    }
  }

  async drop(rows: RecordKey[]): Promise<void> {
    if (rows.length === 0) return;
    const gone = new Set(rows.map(journalKey));
    this.rows = this.rows.filter((r) => !gone.has(journalKey(r)));
  }

  async dropIfOlder(rows: RecordKey[], before: Date): Promise<number> {
    if (rows.length === 0) return 0;
    const gone = new Set(rows.map(journalKey));
    // A row with no writtenAt (put into `rows` by hand) counts as old.
    const older = (r: JournalRow) => (r.writtenAt?.getTime() ?? -Infinity) < before.getTime();
    const kept = this.rows.filter((r) => !(gone.has(journalKey(r)) && older(r)));
    const removed = this.rows.length - kept.length;
    this.rows = kept;
    return removed;
  }
}

const keyColumns = { podId: dnsRecords.podId, type: dnsRecords.type, name: dnsRecords.name, value: dnsRecords.value };
const columns = { ...keyColumns, writtenAt: dnsRecords.writtenAt };
const toRow = (r: { podId: number; type: string; name: string; value: string; writtenAt?: Date }): JournalRow => ({
  podId: r.podId,
  type: r.type as JournalRow['type'],
  name: r.name,
  value: r.value,
  ...(r.writtenAt ? { writtenAt: r.writtenAt } : {}),
});
const matches = (r: RecordKey) =>
  and(eq(dnsRecords.type, r.type), eq(dnsRecords.name, r.name), eq(dnsRecords.value, r.value));
const anyOf = (rows: RecordKey[]) => or(...rows.map((r) => matches(keyOf(r))));

export class DbJournal implements DnsJournal {
  private readonly clock: () => Date;

  constructor(private readonly db: Db, options: JournalOptions = {}) {
    this.clock = options.clock ?? defaultClock;
  }

  async all(): Promise<JournalRow[]> {
    return (await this.db.select(columns).from(dnsRecords)).map(toRow);
  }

  async forPod(podId: number): Promise<JournalRow[]> {
    return (await this.db.select(columns).from(dnsRecords).where(eq(dnsRecords.podId, podId))).map(toRow);
  }

  async record(rows: JournalRow[]): Promise<void> {
    if (rows.length === 0) return;
    const wanted = rows.map(rowOf);
    await this.db.transaction(async (tx) => {
      const read = async (rs: JournalRow[]) => {
        const names = [...new Set(rs.map((r) => r.name))];
        return (await tx.select(keyColumns).from(dnsRecords).where(inArray(dnsRecords.name, names)).for('update')).map(toRow);
      };
      const checked = checkedRows(wanted, await read(wanted));
      // written_at comes from the injected clock (not the DB's now()) so it compares with the provider's clock.
      const at = this.clock();
      // Insert new keys and refresh written_at on keys this pod already holds. A key another pod holds is left
      // alone (the WHERE fails) and not returned: only a parallel writer committing it between the read and this
      // upsert can cause that. Re-check its owner: another pod's row throws DnsError (the transaction rolls back,
      // nothing is written).
      const written = await tx
        .insert(dnsRecords)
        .values(checked.map((r) => ({ ...r, writtenAt: at })))
        .onConflictDoUpdate({
          target: [dnsRecords.type, dnsRecords.name, dnsRecords.value],
          set: { writtenAt: at },
          setWhere: sql`${dnsRecords.podId} = excluded.pod_id`,
        })
        .returning(keyColumns);
      if (written.length === checked.length) return;
      const done = new Set(written.map(journalKey));
      const raced = checked.filter((r) => !done.has(journalKey(r)));
      checkedRows(raced, await read(raced));
      throw new DnsError('DNS journal changed during the write; try again', true);
    });
  }

  async drop(rows: RecordKey[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.delete(dnsRecords).where(anyOf(rows));
  }

  async dropIfOlder(rows: RecordKey[], before: Date): Promise<number> {
    if (rows.length === 0) return 0;
    const gone = await this.db
      .delete(dnsRecords)
      .where(and(anyOf(rows), lt(dnsRecords.writtenAt, before)))
      .returning({ id: dnsRecords.id });
    return gone.length;
  }
}
