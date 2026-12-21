import { describe, expect, it } from 'vitest';
import { daysToRemove } from '@/lib/cron/backup';
import { BACKUP_TABLE_NAMES, BACKUP_TABLES, CHUNK_BYTES, CHUNK_ROWS, chunkRows, sha256, snapshotDigest } from '@/lib/backup/tables';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `n${i + 1}` }));

describe('chunkRows', () => {
  it('no rows → no chunks', () => {
    expect(chunkRows('users', [])).toEqual([]);
  });

  it('exactly CHUNK_ROWS rows → one chunk; one more → two', () => {
    const one = chunkRows('users', rows(CHUNK_ROWS));
    expect(one.map((c) => [c.seq, c.rows])).toEqual([[0, CHUNK_ROWS]]);
    const two = chunkRows('users', rows(CHUNK_ROWS + 1));
    expect(two.map((c) => [c.seq, c.rows])).toEqual([[0, CHUNK_ROWS], [1, 1]]);
    expect(two.flatMap((c) => JSON.parse(c.data))).toEqual(rows(CHUNK_ROWS + 1));
  });

  it('byte bound: a chunk exactly at the limit stays whole; one byte more splits; an oversized row gets its own chunk', () => {
    const row = (len: number) => ({ v: 'x'.repeat(len) });
    const size = (r: object) => Buffer.byteLength(JSON.stringify(r));
    // Two rows that fill a 100-byte chunk exactly: [a,b] = 2 + a + 1 + b.
    const a = row(30);
    const bLen = 100 - 3 - size(a) - size(row(0));
    const exact = chunkRows('pods', [a, row(bLen)], 500, 100);
    expect(exact).toHaveLength(1);
    expect(Buffer.byteLength(exact[0].data)).toBe(100);
    expect(chunkRows('pods', [a, row(bLen + 1)], 500, 100)).toHaveLength(2);
    const big = chunkRows('pods', [row(10), row(300), row(10)], 500, 100);
    expect(big.map((c) => c.rows)).toEqual([1, 1, 1]);
    expect(CHUNK_BYTES).toBe(256 * 1024);
  });

  it('each chunk carries the sha256 of its data; the digest depends on table order, not input order', () => {
    const c = chunkRows('pods', rows(3))[0];
    expect(c.sha256).toBe(sha256(c.data));
    const u = chunkRows('users', rows(1))[0];
    expect(snapshotDigest([c, u])).toBe(snapshotDigest([u, c]));
    expect(snapshotDigest([c, u])).not.toBe(snapshotDigest([{ ...c, rows: 4 }, u]));
  });

  it('the backed-up table set is exactly this, in foreign-key order', () => {
    expect(BACKUP_TABLE_NAMES).toEqual([
      'users',
      'provider_accounts',
      'reserved_names',
      'pods',
      'name_requests',
      'ns_requests',
      'mx_requests',
      'shared_txt',
      'dns_records',
      'announcements',
      'transparency_counts',
    ]);
    expect(BACKUP_TABLES.map((t) => t.name)).toEqual([...BACKUP_TABLE_NAMES]);
    // Who may open Admin is never copied off-site, and so can never come back through a restore.
    expect(BACKUP_TABLE_NAMES).not.toContain('admins');
    expect(BACKUP_TABLE_NAMES).not.toContain('admin_sessions');
    const pods = BACKUP_TABLES.find((t) => t.name === 'pods')!;
    expect(Object.keys(pods.columns)).not.toContain('lastScan');
    expect(Object.keys(pods.columns)).not.toContain('aiCheck');
    expect(Object.keys(pods.columns)).not.toContain('retargetedAt');
    expect(BACKUP_TABLE_NAMES).not.toContain('ai_usage');
    // Announcements go without the admins' logins; the counts table whole.
    const ann = BACKUP_TABLES.find((t) => t.name === 'announcements')!;
    expect(Object.keys(ann.columns)).not.toContain('createdBy');
    expect(Object.keys(ann.columns)).not.toContain('updatedBy');
    expect(Object.keys(BACKUP_TABLES.find((t) => t.name === 'transparency_counts')!.columns).sort()).toEqual(['action', 'count', 'month', 'reason']);
  });
});

describe('daysToRemove (retention)', () => {
  const day = (n: number) => new Date(Date.UTC(2027, 2, 31) - n * 86_400_000).toISOString().slice(0, 10);
  const today = day(0);

  it('keeps the newest 14 complete days (today included) and removes older ones', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ day: day(i), status: 'complete' }));
    expect(daysToRemove(today, rows)).toEqual([19, 18, 17, 16, 15, 14].map(day));
  });

  it('by count, never by age: after missed nights old copies stay until 14 newer complete ones exist', () => {
    const rows = [0, 1, 20, 30, 90].map((i) => ({ day: day(i), status: 'complete' }));
    expect(daysToRemove(today, rows)).toEqual([]);
    // 16 complete days spread over 60 days: only the 2 oldest go.
    const spread = Array.from({ length: 16 }, (_, i) => ({ day: day(i * 4), status: 'complete' }));
    expect(daysToRemove(today, spread)).toEqual([day(60), day(56)]);
  });

  it("'writing' days: today and yesterday stay; two days or older go", () => {
    const rows = [0, 1, 2, 5].map((i) => ({ day: day(i), status: 'writing' }));
    expect(daysToRemove(today, rows)).toEqual([day(5), day(2)]);
  });
});
