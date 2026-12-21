import { describe, it, expect } from 'vitest';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { DnsError } from '@/lib/dns/types';

const cname = (n: string, v = 'a.vercel.app') => ({ relativeName: n, type: 'CNAME' as const, values: [v] });
const a = (n: string, v = '203.0.113.5') => ({ relativeName: n, type: 'A' as const, values: [v] });

describe('FakeDnsProvider', () => {
  it('replaces case-insensitively, leaving one set', async () => {
    const d = new FakeDnsProvider();
    await d.applyPod(1, 'alice', [cname('alice')]);
    await d.applyPod(1, 'alice', [cname('Alice', 'b.vercel.app')]);
    expect(d.sets).toEqual([{ relativeName: 'alice', type: 'CNAME', values: ['b.vercel.app'], podId: 1 }]);
  });


  it('refuses protected names (www, _vercel, selector1._domainkey, a.x._domainkey.alice) and writes nothing', async () => {
    const d = new FakeDnsProvider();
    await expect(d.applyPod(1, 'www', [cname('www')])).rejects.toMatchObject({ message: 'Protected name', retryable: false });
    await expect(d.applyPod(1, '_vercel', [{ relativeName: '_vercel', type: 'TXT', values: ['vc-domain-verify=alice.podu.dev,abc'] }])).rejects.toThrow('Protected name');
    await expect(d.applyPod(1, 'alice', [{ relativeName: 'a.x._domainkey.alice', type: 'TXT', values: ['k'] }])).rejects.toThrow('Protected name');
    await expect(d.applyPod(1, 'alice', [{ relativeName: 'x._domainkey', type: 'TXT', values: ['k'] }])).rejects.toThrow('Protected name');
    expect(d.sets).toEqual([]);
    d.sets.push({ relativeName: 'selector1._domainkey', type: 'CNAME', values: ['x.example.com'], podId: 1 });
    await expect(d.deletePod(1)).rejects.toThrow('Protected name');
    expect(d.sets).toHaveLength(1);
  });

  it('writes TXT on the pod name beside A, _dmarc.<pod>, DKIM TXT and CNAME, and long values unchanged; then removes them', async () => {
    const d = new FakeDnsProvider();
    const key = 'p=' + 'A'.repeat(2046);
    const full = [
      a('alice'),
      { relativeName: 'alice', type: 'TXT' as const, values: ['v=spf1 mx -all', 'x'.repeat(600)] },
      { relativeName: '_dmarc.alice', type: 'TXT' as const, values: ['v=DMARC1; p=none'] },
      { relativeName: 's1._domainkey.alice', type: 'TXT' as const, values: [key] },
      { relativeName: 'tok1._domainkey.alice', type: 'CNAME' as const, values: ['tok1.dkim.amazonses.com'] },
    ];
    await d.applyPod(1, 'alice', full);
    expect(await d.listManaged()).toEqual(full.map((s) => ({ ...s, podId: 1 })));
    await d.applyPod(1, 'alice', [a('alice')]);
    expect(d.sets).toEqual([{ ...a('alice'), podId: 1 }]);
  });

  it('a DKIM name held by another pod or an untagged record is refused', async () => {
    const d = new FakeDnsProvider();
    d.untagged.push({ relativeName: 's1._domainkey.alice', type: 'TXT' });
    await expect(d.applyPod(1, 'alice', [a('alice'), { relativeName: 's1._domainkey.alice', type: 'TXT', values: ['p=k'] }])).rejects.toThrow('does not manage');
    const e = new FakeDnsProvider();
    e.sets.push({ relativeName: '_dmarc.alice', type: 'TXT', values: ['v=DMARC1'], podId: 2 });
    await expect(e.applyPod(1, 'alice', [a('alice'), { relativeName: '_dmarc.alice', type: 'TXT', values: ['v=DMARC1'] }])).rejects.toThrow('another pod');
    expect(e.sets).toHaveLength(1);
  });

  it('refuses a foreign untagged MX at a needed name', async () => {
    const d = new FakeDnsProvider();
    d.untagged.push({ relativeName: 'alice', type: 'MX' });
    await expect(d.applyPod(1, 'alice', [cname('alice')])).rejects.toThrow('does not manage');
    expect(d.sets).toEqual([]);
  });

  it('removing MX from a pod deletes its MX set and keeps the A set', async () => {
    const d = new FakeDnsProvider();
    await d.applyPod(1, 'alice', [a('alice'), { relativeName: 'alice', type: 'MX', values: ['10 mail.example.com'] }]);
    expect(d.sets.map((s) => s.type)).toEqual(['A', 'MX']);
    await d.applyPod(1, 'alice', [a('alice')]);
    expect(d.sets.map((s) => s.type)).toEqual(['A']);
  });

  it('rejects sets outside the pod scope and compares case-insensitively', async () => {
    const d = new FakeDnsProvider();
    await expect(d.applyPod(7, 'alice', [cname('bob')])).rejects.toMatchObject({ message: 'Record outside pod scope', retryable: false });
    d.untagged.push({ relativeName: 'Alice', type: 'CNAME' });
    await expect(d.applyPod(7, 'alice', [cname('alice')])).rejects.toThrow('does not manage');
    expect(d.sets).toEqual([]);
  });

  it('applyPod replaces only that pod sets', async () => {
    const d = new FakeDnsProvider();
    await d.applyPod(1, 'alice', [cname('alice')]);
    await d.applyPod(2, 'bob', [cname('bob')]);
    await d.applyPod(1, 'alice', [cname('alice', 'b.vercel.app')]);
    expect(await d.listManaged()).toEqual([
      { relativeName: 'bob', type: 'CNAME', values: ['a.vercel.app'], podId: 2 },
      { relativeName: 'alice', type: 'CNAME', values: ['b.vercel.app'], podId: 1 },
    ]);
  });

  it('switching CNAME to A deletes the stale CNAME', async () => {
    const d = new FakeDnsProvider();
    await d.applyPod(1, 'alice', [cname('alice')]);
    await d.applyPod(1, 'alice', [a('alice')]);
    expect(d.sets.map((s) => s.type)).toEqual(['A']);
  });

  it('deletePod removes only that pod sets and is idempotent', async () => {
    const d = new FakeDnsProvider();
    await d.applyPod(1, 'alice', [cname('alice')]);
    await d.applyPod(2, 'bob', [cname('bob')]);
    await d.deletePod(1);
    await d.deletePod(1);
    await d.deletePod(99);
    expect(d.sets.map((s) => s.podId)).toEqual([2]);
  });

  it('applyPod with no sets removes the pod sets', async () => {
    const d = new FakeDnsProvider();
    await d.applyPod(1, 'alice', [cname('alice')]);
    await d.applyPod(1, 'alice', []);
    expect(d.sets).toEqual([]);
  });

  it('failNext(1) makes the next mutating call throw a retryable DnsError, then recovers', async () => {
    const d = new FakeDnsProvider();
    d.failNext(1);
    const err = await d.applyPod(1, 'alice', [cname('alice')]).catch((e) => e);
    expect(err).toBeInstanceOf(DnsError);
    expect(err.retryable).toBe(true);
    expect(d.sets).toEqual([]);
    await d.applyPod(1, 'alice', [cname('alice')]);
    expect(d.sets).toHaveLength(1);
    d.failNext(2);
    await expect(d.deletePod(1)).rejects.toMatchObject({ retryable: true });
    await expect(d.deletePod(1)).rejects.toMatchObject({ retryable: true });
    await d.deletePod(1);
  });

  it('failAfterWrites(n) lets n writes through, then throws a non-retryable DnsError once', async () => {
    const d = new FakeDnsProvider();
    d.failAfterWrites(1);
    const txt = { relativeName: '_x.alice', type: 'TXT' as const, values: ['v'] };
    const err = await d.applyPod(1, 'alice', [cname('alice'), txt]).catch((e) => e);
    expect(err).toMatchObject({ message: 'Simulated partial DNS failure', retryable: false });
    expect(d.sets).toEqual([{ relativeName: 'alice', type: 'CNAME', values: ['a.vercel.app'], podId: 1 }]);
    await d.applyPod(1, 'alice', [cname('alice'), txt]);
    expect(d.sets).toHaveLength(2);
    d.failAfterWrites(0, true);
    await expect(d.deletePod(1)).rejects.toMatchObject({ retryable: true });
    expect(d.sets).toHaveLength(2);
  });

  it('refuses a name held by another pod and writes nothing', async () => {
    const d = new FakeDnsProvider();
    await d.applyPod(2, 'alice', [cname('alice')]);
    const err = await d.applyPod(1, 'alice', [cname('alice')]).catch((e) => e);
    expect(err).toMatchObject({ message: 'Name is held by another pod', retryable: false });
    expect(d.sets).toEqual([{ relativeName: 'alice', type: 'CNAME', values: ['a.vercel.app'], podId: 2 }]);
  });

  it('refuses when another pod holds any set at a needed name, before any write', async () => {
    const d = new FakeDnsProvider();
    await d.applyPod(1, 'alice', [cname('alice')]);
    d.sets.push({ relativeName: '_x.alice', type: 'TXT', values: ['v'], podId: 2 });
    await expect(d.applyPod(1, 'alice', [a('alice'), { relativeName: '_x.alice', type: 'TXT', values: ['w'] }])).rejects.toThrow('Name is held by another pod');
    expect(d.sets.map((s) => `${s.podId}:${s.type}`)).toEqual(['1:CNAME', '2:TXT']);
  });

  it('refuses an untagged record at a needed name and writes nothing', async () => {
    const d = new FakeDnsProvider();
    d.untagged.push({ relativeName: '_x.alice', type: 'TXT' });
    await d.applyPod(1, 'alice', [cname('alice')]);
    const err = await d.applyPod(1, 'alice', [a('alice'), { relativeName: '_x.alice', type: 'TXT', values: ['v'] }]).catch((e) => e);
    expect(err).toMatchObject({ message: 'Name is held by a record Podu does not manage', retryable: false });
    expect(d.sets.map((s) => s.type)).toEqual(['CNAME']);
  });

  it('does not match a different pod name that shares a suffix', async () => {
    const d = new FakeDnsProvider();
    await d.applyPod(2, 'malice', [cname('malice')]);
    await d.applyPod(1, 'alice', [cname('alice')]);
    await d.applyPod(1, 'alice', [a('alice')]);
    expect(d.sets.map((s) => `${s.podId}:${s.relativeName}:${s.type}`).sort()).toEqual(['1:alice:A', '2:malice:CNAME']);
  });
});
