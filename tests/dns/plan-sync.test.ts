import { describe, it, expect } from 'vitest';
import { planSync, SYNC_DELETE_CAP, type DesiredPod, type ZoneRecord } from '@/lib/dns/plan';
import type { JournalRow } from '@/lib/dns/journal';
import type { RecordSet } from '@/lib/pods/records';

const z = (type: string, name: string, value: string): ZoneRecord => ({ type, name, value });
const j = (podId: number, type: JournalRow['type'], name: string, value: string): JournalRow => ({ podId, type, name, value });
const cname = (name: string, v: string): RecordSet => ({ relativeName: name, type: 'CNAME', values: [v] });
const pod = (name: string, sets: RecordSet[], status = 'active'): DesiredPod => ({ name, sets, status });
const desired = (entries: [number, DesiredPod][]) => new Map(entries);

describe('planSync', () => {
  it('does nothing when the zone matches the journal and the desired records', () => {
    const plan = planSync({
      desired: desired([[1, pod('alice', [cname('alice', 'a.vercel.app')])]]),
      zone: [z('CNAME', 'alice', 'a.vercel.app'), z('A', '@', '203.0.113.1')],
      journal: [j(1, 'CNAME', 'alice', 'a.vercel.app')],
    });
    expect(plan).toEqual({ reapply: [], deletes: [], dropJournal: [], foreign: [], capped: false });
  });

  it('re-applies a pod when one of its desired records is missing from the zone', () => {
    const plan = planSync({
      desired: desired([
        [2, pod('bob', [cname('bob', 'b.vercel.app')])],
        [1, pod('alice', [{ relativeName: 'alice', type: 'A', values: ['203.0.113.10', '203.0.113.11'] }])],
      ]),
      zone: [z('A', 'alice', '203.0.113.10'), z('CNAME', 'bob', 'b.vercel.app')],
      journal: [j(1, 'A', 'alice', '203.0.113.10'), j(2, 'CNAME', 'bob', 'b.vercel.app')],
    });
    expect(plan.reapply).toEqual([1]);
    expect(plan.deletes).toEqual([]);
  });

  it('compares canonical values: case, trailing dots and MX form do not count as drift', () => {
    const plan = planSync({
      desired: desired([[1, pod('alice', [
        { relativeName: 'alice', type: 'A', values: ['203.0.113.10'] },
        { relativeName: 'alice', type: 'MX', values: ['10 mail.example.com'] },
        { relativeName: '_v.alice', type: 'TXT', values: ['Keep-Case'] },
      ])]]),
      zone: [z('A', 'Alice', '203.0.113.10'), z('MX', 'alice', '10 Mail.Example.com.'), z('TXT', '_v.alice', 'Keep-Case')],
      journal: [j(1, 'A', 'alice', '203.0.113.10'), j(1, 'MX', 'alice', '10 mail.example.com'), j(1, 'TXT', '_v.alice', 'Keep-Case')],
    });
    expect(plan).toEqual({ reapply: [], deletes: [], dropJournal: [], foreign: [], capped: false });
  });

  it('TXT on the pod name beside A and a DKIM CNAME under the pod: in sync, then drift both ways', () => {
    const sets = [
      { relativeName: 'alice', type: 'A' as const, values: ['203.0.113.10'] },
      { relativeName: 'alice', type: 'TXT' as const, values: ['v=spf1 mx -all', 'x'.repeat(600)] },
      cname('tok1._domainkey.alice', 'tok1.dkim.amazonses.com'),
    ];
    const zone = [z('A', 'alice', '203.0.113.10'), z('TXT', 'alice', 'v=spf1 mx -all'), z('TXT', 'alice', 'x'.repeat(600)), z('CNAME', 'tok1._domainkey.alice', 'tok1.dkim.amazonses.com')];
    const journal = [j(1, 'A', 'alice', '203.0.113.10'), j(1, 'TXT', 'alice', 'v=spf1 mx -all'), j(1, 'TXT', 'alice', 'x'.repeat(600)), j(1, 'CNAME', 'tok1._domainkey.alice', 'tok1.dkim.amazonses.com')];
    expect(planSync({ desired: desired([[1, pod('alice', sets)]]), zone, journal })).toEqual({ reapply: [], deletes: [], dropJournal: [], foreign: [], capped: false });
    // The TXT on the name went missing: re-apply.
    expect(planSync({ desired: desired([[1, pod('alice', sets)]]), zone: zone.filter((r) => r.type !== 'TXT'), journal }).reapply).toEqual([1]);
    // MX (and with it SPF and DKIM) removed from the pod: the stale records journaled to it are deleted.
    const plan = planSync({ desired: desired([[1, pod('alice', [sets[0]])]]), zone, journal });
    expect(plan.deletes).toEqual([j(1, 'TXT', 'alice', 'v=spf1 mx -all'), j(1, 'TXT', 'alice', 'x'.repeat(600)), j(1, 'CNAME', 'tok1._domainkey.alice', 'tok1.dkim.amazonses.com')]);
    expect(plan.reapply).toEqual([]);
  });

  it('TXT is case-sensitive: a different case is a missing desired record', () => {
    const plan = planSync({
      desired: desired([[1, pod('alice', [cname('alice', 'a.vercel.app'), { relativeName: '_v.alice', type: 'TXT', values: ['Abc'] }])]]),
      zone: [z('CNAME', 'alice', 'a.vercel.app'), z('TXT', '_v.alice', 'abc')],
      journal: [j(1, 'CNAME', 'alice', 'a.vercel.app')],
    });
    expect(plan.reapply).toEqual([1]);
    expect(plan.foreign).toEqual([{ name: '_v.alice', type: 'TXT' }]);
  });

  it('deletes records journaled to a pod that no longer exists, or to a deleting pod', () => {
    const plan = planSync({
      desired: desired([[3, pod('carol', [cname('carol', 'c.vercel.app')], 'deleting')]]),
      zone: [z('CNAME', 'gone', 'g.vercel.app'), z('CNAME', 'carol', 'c.vercel.app')],
      journal: [j(9, 'CNAME', 'gone', 'g.vercel.app'), j(3, 'CNAME', 'carol', 'c.vercel.app')],
    });
    expect(plan.deletes).toEqual([j(9, 'CNAME', 'gone', 'g.vercel.app'), j(3, 'CNAME', 'carol', 'c.vercel.app')]);
    expect(plan.reapply).toEqual([]);
  });

  it('deletes a journaled record the pod no longer wants (stale value)', () => {
    const plan = planSync({
      desired: desired([[1, pod('alice', [cname('alice', 'new.vercel.app')])]]),
      zone: [z('CNAME', 'alice', 'old.vercel.app')],
      journal: [j(1, 'CNAME', 'alice', 'old.vercel.app')],
    });
    expect(plan.deletes).toEqual([j(1, 'CNAME', 'alice', 'old.vercel.app')]);
    expect(plan.reapply).toEqual([1]);
  });

  it('never re-applies a suspended pod and deletes its journaled leftovers', () => {
    const plan = planSync({
      desired: desired([[1, pod('alice', [cname('alice', 'a.vercel.app'), { relativeName: '_v.alice', type: 'TXT', values: ['x'] }], 'suspended')]]),
      zone: [z('CNAME', 'alice', 'a.vercel.app')],
      journal: [j(1, 'CNAME', 'alice', 'a.vercel.app'), j(1, 'TXT', '_v.alice', 'x')],
    });
    expect(plan.reapply).toEqual([]);
    expect(plan.deletes).toEqual([j(1, 'CNAME', 'alice', 'a.vercel.app')]);
    expect(plan.dropJournal).toEqual([j(1, 'TXT', '_v.alice', 'x')]);
  });

  it('drops journal rows whose record is neither in the zone nor desired; keeps desired ones', () => {
    const plan = planSync({
      desired: desired([[1, pod('alice', [cname('alice', 'a.vercel.app')])]]),
      zone: [z('A', '@', '203.0.113.1')],
      journal: [j(1, 'CNAME', 'alice', 'a.vercel.app'), j(1, 'TXT', '_old.alice', 'x'), j(7, 'A', 'gone', '203.0.113.7')],
    });
    expect(plan.dropJournal).toEqual([j(1, 'TXT', '_old.alice', 'x'), j(7, 'A', 'gone', '203.0.113.7')]);
    expect(plan.reapply).toEqual([1]);
    expect(plan.deletes).toEqual([]);
  });

  it('reports unjournaled records in a pod scope as foreign and never touches records outside any scope', () => {
    const plan = planSync({
      desired: desired([[1, pod('alice', [cname('alice', 'a.vercel.app')])]]),
      zone: [
        z('CNAME', 'alice', 'a.vercel.app'), z('TXT', '_x.alice', 'hand-made'), z('TXT', '_x.alice', 'another'),
        z('A', '@', '203.0.113.1'), z('CNAME', 'www', 'site.example.com'), z('SRV', 'malice', '0 5 5060 sip.example.com'),
      ],
      journal: [j(1, 'CNAME', 'alice', 'a.vercel.app')],
    });
    expect(plan.foreign).toEqual([{ name: '_x.alice', type: 'TXT' }]);
    expect(plan.deletes).toEqual([]);
  });

  it('never deletes a protected name, even when the journal says a gone pod wrote it', () => {
    const plan = planSync({
      desired: desired([]),
      zone: [z('CNAME', 'www', 'site.example.com'), z('TXT', '@', 'v=spf1 -all'), z('TXT', 's._domainkey', 'k=rsa')],
      journal: [j(9, 'CNAME', 'www', 'site.example.com'), j(9, 'TXT', '@', 'v=spf1 -all'), j(9, 'TXT', 's._domainkey', 'k=rsa')],
    });
    expect(plan.deletes).toEqual([]);
    expect(plan.dropJournal).toEqual([]);
  });

  it(`caps deletions at ${SYNC_DELETE_CAP}: 20 stale records are deleted`, () => {
    const zone = Array.from({ length: 20 }, (_, i) => z('CNAME', `gone${i}`, 'g.vercel.app'));
    const journal = zone.map((r) => j(9, 'CNAME', r.name, r.value));
    const plan = planSync({ desired: desired([]), zone, journal });
    expect(SYNC_DELETE_CAP).toBe(20);
    expect(plan.capped).toBe(false);
    expect(plan.deletes).toHaveLength(20);
  });

  it('caps deletions: 21 stale records → capped, nothing deleted and no journal rows dropped', () => {
    const zone = Array.from({ length: 21 }, (_, i) => z('CNAME', `gone${i}`, 'g.vercel.app'));
    const journal = [...zone.map((r) => j(9, 'CNAME', r.name, r.value)), j(9, 'A', 'absent', '203.0.113.9')];
    const plan = planSync({ desired: desired([[1, pod('alice', [cname('alice', 'a.vercel.app')])]]), zone, journal });
    expect(plan.capped).toBe(true);
    expect(plan.deletes).toEqual([]);
    expect(plan.dropJournal).toEqual([]);
    expect(plan.reapply).toEqual([1]);
    expect(plan.capCounts).toEqual({ deletes: 21, drops: 1 });
  });

  it('journal drops count toward the same cap: 15 deletes + 6 drops → capped, nothing deleted or dropped', () => {
    const zone = Array.from({ length: 15 }, (_, i) => z('CNAME', `gone${i}`, 'g.vercel.app'));
    const journal = [
      ...zone.map((r) => j(9, 'CNAME', r.name, r.value)),
      ...Array.from({ length: 6 }, (_, i) => j(9, 'A', `absent${i}`, '203.0.113.9')),
    ];
    const plan = planSync({ desired: desired([]), zone, journal });
    expect(plan).toMatchObject({ capped: true, deletes: [], dropJournal: [], capCounts: { deletes: 15, drops: 6 } });
  });

  it('15 deletes + 5 drops (20) stays under the cap', () => {
    const zone = Array.from({ length: 15 }, (_, i) => z('CNAME', `gone${i}`, 'g.vercel.app'));
    const journal = [
      ...zone.map((r) => j(9, 'CNAME', r.name, r.value)),
      ...Array.from({ length: 5 }, (_, i) => j(9, 'A', `absent${i}`, '203.0.113.9')),
    ];
    const plan = planSync({ desired: desired([]), zone, journal });
    expect(plan.capped).toBe(false);
    expect(plan.deletes).toHaveLength(15);
    expect(plan.dropJournal).toHaveLength(5);
  });

  it('an empty listing while the journal is not empty is an anomaly: capped, nothing deleted or dropped', () => {
    const journal = Array.from({ length: 3 }, (_, i) => j(9, 'CNAME', `p${i}`, 'x.vercel.app'));
    const plan = planSync({ desired: desired([]), zone: [], journal });
    expect(plan).toMatchObject({ capped: true, deletes: [], dropJournal: [], capCounts: { deletes: 0, drops: 3 } });
  });

  it('an empty listing with an empty journal is not an anomaly', () => {
    const plan = planSync({ desired: desired([[1, pod('alice', [cname('alice', 'a.vercel.app')])]]), zone: [], journal: [] });
    expect(plan).toEqual({ reapply: [1], deletes: [], dropJournal: [], foreign: [], capped: false });
  });

  it('a record in a Spaceship-managed group is never deleted, even when journaled', () => {
    const plan = planSync({
      desired: desired([]),
      zone: [{ ...z('CNAME', 'gone', 'g.vercel.app'), system: true }],
      journal: [j(9, 'CNAME', 'gone', 'g.vercel.app')],
    });
    expect(plan.deletes).toEqual([]);
    expect(plan.dropJournal).toEqual([]);
  });

  it('is pure: does not mutate its input', () => {
    const input = {
      desired: desired([[1, pod('alice', [cname('alice', 'a.vercel.app')])]]),
      zone: [z('CNAME', 'gone', 'g.vercel.app')],
      journal: [j(9, 'CNAME', 'gone', 'g.vercel.app')],
    };
    const copy = structuredClone(input);
    planSync(input);
    expect(input).toEqual(copy);
  });
});
