import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb } from '../helpers/db';
import { DbJournal, MemoryJournal, journalKey, type DnsJournal, type JournalRow } from '@/lib/dns/journal';
import { DnsError } from '@/lib/dns/types';
import { dnsRecords } from '@/db/schema';
import type { Db } from '@/db/client';

const a = (podId: number, name = 'alice', value = '203.0.113.5'): JournalRow => ({ podId, type: 'A', name, value });
const txt = (podId: number, value: string, name = '_vercel.alice'): JournalRow => ({ podId, type: 'TXT', name, value });
const sortRows = (rows: JournalRow[]) => [...rows].sort((x, y) => journalKey(x).localeCompare(journalKey(y)));

describe('journalKey', () => {
  it('upper-cases the type, lower-cases the name, and the value except for TXT', () => {
    expect(journalKey({ type: 'cname', name: 'Alice', value: 'A.Vercel.App' })).toBe('CNAME/alice/a.vercel.app');
    expect(journalKey({ type: 'TXT', name: '_Vercel.Alice', value: 'Abc' })).toBe('TXT/_vercel.alice/Abc');
  });
});

/** A fake clock shared by a test and its journal; `tick` moves it forward. */
function fakeClock(start = Date.parse('2027-01-01T00:00:00Z')) {
  let t = start;
  return { now: () => new Date(t), tick: (ms: number) => { t += ms; } };
}
type Clock = ReturnType<typeof fakeClock>;
/** Rows without `writtenAt`, for comparing contents. */
const bare = (rows: JournalRow[]): JournalRow[] => rows.map(({ podId, type, name, value }) => ({ podId, type, name, value }));

const stores: [string, (clock?: Clock) => Promise<DnsJournal>][] = [
  ['MemoryJournal', async (c) => new MemoryJournal(c && { clock: c.now })],
  ['DbJournal', async (c) => new DbJournal(await createTestDb(), c && { clock: c.now })],
];

describe.each(stores)('%s', (_label, make) => {
  let j: DnsJournal;
  let clock: Clock;
  beforeEach(async () => { clock = fakeClock(); j = await make(clock); });

  it('round trip: record → forPod → all → drop', async () => {
    await j.record([a(1), a(1, 'alice', '203.0.113.6'), a(2, 'bob')]);
    expect(sortRows(bare(await j.forPod(1)))).toEqual(sortRows([a(1), a(1, 'alice', '203.0.113.6')]));
    expect(bare(await j.forPod(3))).toEqual([]);
    expect(sortRows(bare(await j.all()))).toEqual(sortRows([a(1), a(1, 'alice', '203.0.113.6'), a(2, 'bob')]));
    await j.drop([{ type: 'A', name: 'alice', value: '203.0.113.5' }, { type: 'A', name: 'nobody', value: '203.0.113.9' }]);
    expect(sortRows(bare(await j.all()))).toEqual(sortRows([a(1, 'alice', '203.0.113.6'), a(2, 'bob')]));
  });

  it('stores names in lower case', async () => {
    await j.record([a(1, 'Alice')]);
    expect(bare(await j.forPod(1))).toEqual([a(1, 'alice')]);
  });

  it('treats CNAME values case-insensitively for conflicts and drop', async () => {
    await j.record([{ podId: 1, type: 'CNAME', name: 'alice', value: 'a.vercel.app' }]);
    await expect(j.record([{ podId: 2, type: 'CNAME', name: 'ALICE', value: 'A.Vercel.App' }])).rejects.toThrow('Name is held by another pod');
    await j.record([{ podId: 1, type: 'CNAME', name: 'alice', value: 'A.VERCEL.APP' }]);
    expect(await j.all()).toHaveLength(1);
    await j.drop([{ type: 'CNAME', name: 'Alice', value: 'A.Vercel.App' }]);
    expect(bare(await j.all())).toEqual([]);
  });

  it('keeps TXT case: Abc and abc are distinct records', async () => {
    await j.record([txt(1, 'Abc'), txt(1, 'abc')]);
    expect(sortRows(bare(await j.forPod(1)))).toEqual(sortRows([txt(1, 'Abc'), txt(1, 'abc')]));
    await j.record([txt(2, 'ABC')]);
    await j.drop([{ type: 'TXT', name: '_vercel.alice', value: 'abc' }]);
    expect(sortRows(bare(await j.all()))).toEqual(sortRows([txt(1, 'Abc'), txt(2, 'ABC')]));
  });

  it('throws DnsError (not retryable) on another pod\'s record and writes nothing', async () => {
    await j.record([a(1)]);
    const err = await j.record([a(2, 'bob'), a(2)]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DnsError);
    expect((err as DnsError).message).toBe('Name is held by another pod');
    expect((err as DnsError).retryable).toBe(false);
    expect(bare(await j.all())).toEqual([a(1)]);
  });

  it('re-recording the same pod\'s row is a no-op', async () => {
    await j.record([a(1)]);
    await j.record([a(1), a(1)]);
    expect(bare(await j.all())).toEqual([a(1)]);
  });

  it('empty arrays are no-ops', async () => {
    await j.record([]);
    await j.drop([]);
    expect(await j.dropIfOlder([], clock.now())).toBe(0);
    expect(bare(await j.all())).toEqual([]);
  });

  it('reads return writtenAt from the injected clock', async () => {
    await j.record([a(1)]);
    expect(await j.all()).toEqual([{ ...a(1), writtenAt: clock.now() }]);
    expect(await j.forPod(1)).toEqual([{ ...a(1), writtenAt: clock.now() }]);
  });

  it('re-recording the same pod\'s row refreshes writtenAt (and only that row)', async () => {
    const t0 = clock.now();
    await j.record([a(1), a(1, 'bob')]);
    clock.tick(60_000);
    await j.record([a(1, 'ALICE')]);
    const rows = sortRows(await j.all());
    expect(rows.map((r) => [r.name, r.writtenAt?.getTime()])).toEqual([['alice', clock.now().getTime()], ['bob', t0.getTime()]]);
  });

  it('another pod\'s conflict still throws and leaves the owner\'s writtenAt untouched', async () => {
    const t0 = clock.now();
    await j.record([a(1)]);
    clock.tick(60_000);
    await expect(j.record([a(2)])).rejects.toThrow('Name is held by another pod');
    expect(await j.all()).toEqual([{ ...a(1), writtenAt: t0 }]);
  });

  it('dropIfOlder removes only rows written before the cut-off and returns the count', async () => {
    await j.record([a(1), a(1, 'bob')]);
    clock.tick(1_000);
    const cut = clock.now();
    await j.record([a(1, 'bob'), a(1, 'carol')]); // bob re-asserted at the cut-off, carol new
    clock.tick(1_000);
    const removed = await j.dropIfOlder([a(1), { type: 'A', name: 'BOB', value: '203.0.113.5' }, a(1, 'carol'), a(1, 'nobody')], cut);
    expect(removed).toBe(1);
    expect(sortRows(bare(await j.all()))).toEqual(sortRows([a(1, 'bob'), a(1, 'carol')]));
  });
});

describe('DbJournal without a database call for empty input', () => {
  it('does not touch the db', async () => {
    const throwing = new Proxy({}, { get() { throw new Error('db touched'); } });
    const j = new DbJournal(throwing as never);
    await j.record([]);
    await j.drop([]);
    expect(await j.dropIfOlder([], new Date())).toBe(0);
  });
});

// Simulates a parallel writer committing the same key between DbJournal.record's read and its insert:
// the rival row is inserted on the same transaction just before record's own insert runs.
function racingDb(db: Db, rival: JournalRow): Db {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop !== 'transaction') return Reflect.get(target, prop, receiver);
      return (cb: (tx: unknown) => Promise<unknown>) =>
        target.transaction(async (tx) => {
          let raced = false;
          const txp = new Proxy(tx, {
            get(t, p, r) {
              if (p !== 'insert') return Reflect.get(t, p, r);
              return (table: typeof dnsRecords) => {
                if (!raced) { raced = true; void t.insert(dnsRecords).values(rival).then(() => undefined); }
                return t.insert(table);
              };
            },
          });
          return cb(txp);
        });
    },
  });
}

describe('DbJournal when a parallel writer inserts the same key first', () => {
  it('maps another pod\'s racing row to DnsError and writes nothing', async () => {
    const db = await createTestDb();
    const j = new DbJournal(racingDb(db, a(2)));
    const err = await j.record([a(1, 'alice', '203.0.113.7'), a(1)]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DnsError);
    expect((err as DnsError).message).toBe('Name is held by another pod');
    expect((err as DnsError).retryable).toBe(false);
    expect(bare(await new DbJournal(db).all())).toEqual([]);
  });

  it('treats the same pod\'s racing row as already recorded', async () => {
    const db = await createTestDb();
    const j = new DbJournal(racingDb(db, a(1)));
    await j.record([a(1), a(1, 'alice', '203.0.113.7')]);
    expect(sortRows(bare(await new DbJournal(db).all()))).toEqual(sortRows([a(1), a(1, 'alice', '203.0.113.7')]));
  });
});
