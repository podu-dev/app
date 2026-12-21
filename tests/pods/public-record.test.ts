import { describe, expect, it } from 'vitest';
import { PUBLIC_RECORD_STATUSES, publicRecord } from '@/lib/pods/public-record';

const CLAIMED = new Date('2026-11-01T10:00:00.000Z');
/** A pod row as the pod page reads it: it has a host, which the public record leaves out. */
const row = (r: { name: string; login: string; host: string | null; status: string; records: unknown; createdAt: Date }) => r;

describe('publicRecord: the pod as its public record (pod page, Public record)', () => {
  it('a pointed pod: name, owner login, records, claim date; nothing else (no host: Look up doesn’t show it)', () => {
    const r = publicRecord(row({ name: 'alice', login: 'alice', host: 'vercel', status: 'active', records: { '@': { CNAME: 'alice.vercel.app' } }, createdAt: CLAIMED }), []);
    expect(JSON.stringify(r)).toBe('{"name":"alice","owner":{"github":"alice"},"records":{"@":{"CNAME":"alice.vercel.app"}},"claimed":"2026-11-01"}');
  });

  it('a reserved pod: status reserved, with its stored records', () => {
    const r = publicRecord(row({ name: 'waiting', login: 'alice', host: null, status: 'reserved', records: { _discord: { TXT: ['dh=0abc'] } }, createdAt: CLAIMED }), []);
    expect(JSON.stringify(r)).toBe('{"name":"waiting","owner":{"github":"alice"},"status":"reserved","records":{"_discord":{"TXT":["dh=0abc"]}},"claimed":"2026-11-01"}');
  });

  it('adds shared verification values only when there are any', () => {
    const v = [{ name: '_vercel.podu.dev', value: 'vc-domain-verify=alice.podu.dev,abc' }];
    expect(publicRecord(row({ name: 'alice', login: 'alice', host: 'vercel', status: 'broken', records: {}, createdAt: CLAIMED }), v)).toEqual({
      name: 'alice',
      owner: { github: 'alice' },
      records: {},
      claimed: '2026-11-01',
      verification: v,
    });
  });

  it('keys the owner by the provider of the account they first signed in with; no provider (older rows) stays github', () => {
    const base = { name: 'lab', login: 'alab', host: null, status: 'active', records: {}, createdAt: CLAIMED };
    expect(JSON.stringify(publicRecord({ ...base, provider: 'gitlab' }, []))).toBe('{"name":"lab","owner":{"gitlab":"alab"},"records":{},"claimed":"2026-11-01"}');
    expect(JSON.stringify(publicRecord({ ...base, provider: 'github' }, []))).toBe('{"name":"lab","owner":{"github":"alab"},"records":{},"claimed":"2026-11-01"}');
    expect(JSON.stringify(publicRecord({ ...base, provider: null }, []))).toBe('{"name":"lab","owner":{"github":"alab"},"records":{},"claimed":"2026-11-01"}');
  });

  it('is shown for reserved, active, broken and pending pods only', () => {
    expect([...PUBLIC_RECORD_STATUSES].sort()).toEqual(['active', 'broken', 'pending', 'reserved']);
  });
});
