import { describe, it, expect, vi } from 'vitest';
vi.mock('@/auth', () => ({ auth: async () => null }));
import { clientIp } from '@/lib/api/http';

const reqWith = (headers: Record<string, string>) => new Request('https://dash.podu.dev/api/check', { headers });

describe('clientIp', () => {
  it('trusts x-real-ip first: a client-sent x-forwarded-for cannot change the address', () => {
    // On Vercel the platform sets x-real-ip (and overwrites x-forwarded-for) to the connecting client's address.
    for (const fake of ['198.51.100.1', '198.51.100.2, 198.51.100.3', 'garbage']) {
      expect(clientIp(reqWith({ 'x-real-ip': '203.0.113.5', 'x-forwarded-for': fake }))).toBe('203.0.113.5');
    }
  });
  it('falls back to the first x-forwarded-for entry when x-real-ip is absent', () => {
    expect(clientIp(reqWith({ 'x-forwarded-for': '203.0.113.9, 198.51.100.7' }))).toBe('203.0.113.9');
    expect(clientIp(reqWith({ 'x-forwarded-for': ' 2001:db8::1 ' }))).toBe('2001:db8::1');
  });
  it('a value that is not an IP address counts as none, so made-up strings share one key', () => {
    expect(clientIp(reqWith({ 'x-real-ip': 'random-1' }))).toBeNull();
    expect(clientIp(reqWith({ 'x-forwarded-for': 'random-2' }))).toBeNull();
    expect(clientIp(reqWith({ 'x-forwarded-for': '0x7f.1' }))).toBeNull();
    expect(clientIp(reqWith({}))).toBeNull();
  });
  it('ignores x-vercel-forwarded-for and other client-settable headers', () => {
    expect(clientIp(reqWith({ 'x-vercel-forwarded-for': '198.51.100.9', 'cf-connecting-ip': '198.51.100.10' }))).toBeNull();
  });
});
