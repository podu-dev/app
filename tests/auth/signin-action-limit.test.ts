import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({
  deps: null as unknown,
  now: new Date('2027-03-01T10:00:15.000Z'),
  ip: '203.0.113.80',
  notices: [] as string[],
  signIn: vi.fn(async () => undefined),
  oauth: vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'https://github.com/login/oauth/authorize' } })),
}));
vi.mock('@/auth', () => ({ signIn: h.signIn, handlers: { GET: h.oauth, POST: h.oauth } }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));
vi.mock('@/lib/auth/signin-notice', () => ({
  writeSignInNotice: async (c: string) => void h.notices.push(c),
  clearSignInNotice: async () => void h.notices.push('cleared'),
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-real-ip': h.ip }) }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

import { signInWithGitHub } from '@/app/(slim)/signin/actions';
import { POST as AUTH_POST } from '@/app/api/auth/[...nextauth]/route';

let db: Db;
const form = (callbackUrl: string) => {
  const f = new FormData();
  f.set('callbackUrl', callbackUrl);
  return f;
};
const LIMITED = 'REDIRECT /signin?callbackUrl=%2Fclaim%3Fname%3Dalice';

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, now: () => h.now };
});
beforeEach(() => {
  h.signIn.mockClear();
});

describe('the sign-in server action is rate-limited per address (same bucket as /api/auth signin + callback)', () => {
  it('20 starts a minute go to GitHub; the 21st goes back to /signin with a fixed error and never calls Auth.js', async () => {
    h.ip = '203.0.113.80';
    h.notices = [];
    for (let i = 0; i < 20; i++) await signInWithGitHub(form('/claim?name=alice'));
    expect(h.signIn).toHaveBeenCalledTimes(20);
    // Every start clears an earlier notice before going to the provider.
    expect(h.notices).toEqual(Array(20).fill('cleared'));
    await expect(signInWithGitHub(form('/claim?name=alice'))).rejects.toThrow(LIMITED);
    // The reason goes in the notice cookie, not the URL.
    expect(h.notices.at(-1)).toBe('RateLimited');
    // The callbackUrl is sanitised before it goes back into the URL.
    await expect(signInWithGitHub(form('//evil.example'))).rejects.toThrow('REDIRECT /signin?callbackUrl=%2Fpods');
    expect(h.signIn).toHaveBeenCalledTimes(20);
    // Another address is unaffected; a minute later the first one may try again.
    h.ip = '203.0.113.81';
    await signInWithGitHub(form('/pods'));
    expect(h.signIn).toHaveBeenCalledTimes(21);
    h.now = new Date('2027-03-01T10:01:05.000Z');
    h.ip = '203.0.113.80';
    await signInWithGitHub(form('/pods'));
    expect(h.signIn).toHaveBeenCalledTimes(22);
  });

  it('shares the bucket with /api/auth/signin: 10 route hits + 10 action starts, then the action is limited', async () => {
    h.now = new Date('2027-03-01T11:00:10.000Z');
    h.ip = '203.0.113.82';
    for (let i = 0; i < 10; i++) {
      const r = await AUTH_POST(new NextRequest('http://localhost:3000/api/auth/signin/github', { method: 'POST', headers: { 'x-real-ip': h.ip }, body: 'csrfToken=x' }));
      expect(r.status).toBe(302);
      await signInWithGitHub(form('/claim?name=alice'));
    }
    await expect(signInWithGitHub(form('/claim?name=alice'))).rejects.toThrow(LIMITED);
    expect((await AUTH_POST(new NextRequest('http://localhost:3000/api/auth/signin/github', { method: 'POST', headers: { 'x-real-ip': h.ip }, body: 'csrfToken=x' }))).status).toBe(429);
  });
});
