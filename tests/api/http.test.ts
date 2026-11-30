import { describe, it, expect, vi, afterEach } from 'vitest';
vi.mock('@/auth', () => ({ auth: async () => null }));
import { guarded } from '@/lib/api/http';
import { DnsError } from '@/lib/dns/types';

afterEach(() => vi.restoreAllMocks());

const run = async (e: unknown) => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const r = await guarded(async () => { throw e; });
  expect(r.status).toBe(500);
  expect(await r.json()).toEqual({ error: 'Something went wrong. Please try again.' });
  const calls = [...spy.mock.calls];
  spy.mockRestore();
  return calls;
};

describe('guarded', () => {
  it('logs the SQLSTATE of a database error, never its message', async () => {
    const e = Object.assign(new Error('duplicate key value password=hunter2'), { code: '23505' });
    const calls = await run(e);
    expect(calls).toEqual([['API error', 'Error', { code: '23505' }]]);
  });
  it('logs a cause code from a wrapped driver error', async () => {
    const e = new Error('Failed query: select secret', { cause: Object.assign(new Error('conn refused secret'), { code: 'ECONNREFUSED' }) });
    expect(await run(e)).toEqual([['API error', 'Error', { causeCode: 'ECONNREFUSED' }]]);
  });
  it('logs the retryable flag of a DnsError', async () => {
    expect(await run(new DnsError('Azure DNS PUT CNAME/alice failed with status 400', false))).toEqual([['API error', 'DnsError', { retryable: false }]]);
  });
  it('drops codes that do not look like codes, and handles non-errors', async () => {
    const e = Object.assign(new Error('x'), { code: 'Bearer abc.def/ghi token' });
    expect(await run(e)).toEqual([['API error', 'Error', {}]]);
    expect(await run('a string with a secret')).toEqual([['API error', 'unknown error', {}]]);
  });
});
