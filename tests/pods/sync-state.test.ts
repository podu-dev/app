import { describe, expect, it } from 'vitest';
import { recordKey } from '@/lib/dns/plan';
import { refusedReason, syncLabel, syncState } from '@/lib/pods/sync-state';

const CNAME = { type: 'CNAME', name: 'alice', value: 'alice.vercel.app' };
const TXT = { type: 'TXT', name: '_discord.alice', value: 'dh=0abc' };
const MX = { type: 'MX', name: 'alice', value: '10 mx.example.com' };
const journal = (...rows: { type: string; name: string; value: string }[]) => new Set(rows.map(recordKey));

describe('syncState: a record against the DNS journal (the provider keeps one: Spaceship)', () => {
  it('a record the journal holds is live in DNS', () => {
    const ctx = { status: 'active', dnsError: null, journal: journal(CNAME, TXT, MX) };
    expect(syncState(CNAME, ctx)).toEqual({ kind: 'live' });
    expect(syncState(TXT, ctx)).toEqual({ kind: 'live' });
    expect(syncState(MX, ctx)).toEqual({ kind: 'live' });
  });

  it('matches like the journal: name and host values in any case, TXT case is data', () => {
    const ctx = { status: 'active', dnsError: null, journal: journal(CNAME, TXT) };
    expect(syncState({ type: 'CNAME', name: 'Alice', value: 'Alice.Vercel.App' }, ctx)).toEqual({ kind: 'live' });
    expect(syncState({ ...TXT, value: 'DH=0ABC' }, ctx)).toEqual({ kind: 'waiting' });
  });

  it('matches with the canonical record key of the DNS planner: trailing dots, MX spacing and padded names', () => {
    const ctx = { status: 'active', dnsError: null, journal: journal({ type: 'CNAME', name: 'alice.', value: 'alice.vercel.app.' }, { type: 'MX', name: 'alice', value: '10  MX.Example.com.' }) };
    expect(syncState(CNAME, ctx)).toEqual({ kind: 'live' });
    expect(syncState(MX, ctx)).toEqual({ kind: 'live' });
    expect(syncState({ type: 'cname', name: ' Alice ', value: 'alice.vercel.app' }, ctx)).toEqual({ kind: 'live' });
  });

  it('a record the journal lacks is waiting to sync (no error, or a retryable one)', () => {
    expect(syncState(TXT, { status: 'active', dnsError: null, journal: journal(CNAME) })).toEqual({ kind: 'waiting' });
    expect(syncState(TXT, { status: 'pending', dnsError: 'Spaceship PUT failed with status 503', journal: journal() })).toEqual({ kind: 'waiting' });
  });

  it('a permanent refusal marks the records the journal lacks as refused, with a plain reason; journaled ones stay live', () => {
    const ctx = { status: 'pending', dnsError: 'permanent: Name is held by a record Podu does not manage', journal: journal(TXT) };
    expect(syncState(CNAME, ctx)).toEqual({ kind: 'refused', reason: "a record Podu doesn't manage already uses this name" });
    expect(syncState(TXT, ctx)).toEqual({ kind: 'live' });
  });
});

describe('syncState without a journal (Azure DNS until the cutover, the fake provider)', () => {
  it('settled pods (active, broken, reserved without an error) are live', () => {
    for (const status of ['active', 'broken', 'reserved']) expect(syncState(CNAME, { status, dnsError: null, journal: null }), status).toEqual({ kind: 'live' });
  });

  it('pending, or any retryable error, is waiting; a permanent error is refused', () => {
    expect(syncState(CNAME, { status: 'pending', dnsError: null, journal: null })).toEqual({ kind: 'waiting' });
    expect(syncState(TXT, { status: 'reserved', dnsError: 'Azure PUT failed with status 500', journal: null })).toEqual({ kind: 'waiting' });
    expect(syncState(CNAME, { status: 'pending', dnsError: 'permanent: Protected name', journal: null })).toEqual({ kind: 'refused', reason: 'this name is kept for Podu itself' });
  });
});

describe('refusedReason never shows the raw provider text', () => {
  it('maps known refusals to plain words and anything else to one safe sentence', () => {
    expect(refusedReason('permanent: Name is held by another pod')).toBe('another pod already uses this name');
    expect(refusedReason('permanent: Too many records in one change')).toBe('too many records in one change');
    expect(refusedReason('permanent: Invalid record set')).toBe("the record isn't valid");
    expect(refusedReason('permanent: Spaceship PUT https://spaceship.dev/api/v1/x?secret failed with status 422')).toBe('the DNS provider turned it down');
  });

  it('labels: "Live in DNS", "Waiting to sync", "Refused: <reason>"', () => {
    expect(syncLabel({ kind: 'live' })).toBe('Live in DNS');
    expect(syncLabel({ kind: 'waiting' })).toBe('Waiting to sync');
    expect(syncLabel({ kind: 'refused', reason: 'another pod already uses this name' })).toBe('Refused: another pod already uses this name');
  });
});
