import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Auth } from '@auth/core';
import { encode } from '@auth/core/jwt';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { providerAccounts, users } from '@/db/schema';

/**
 * Whole Auth.js session reads (GET /api/auth/session) with the real config: sessions made before they carried the
 * sign-in account are upgraded to the GitHub account with the same id, or ended.
 */
const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/db/client', () => ({ getDb: () => h.db }));

import { authConfig } from '@/lib/auth/config';

const SECRET = 'test-secret-'.repeat(4);
const DASH = 'http://localhost:3000';
const NAME = 'authjs.session-token';
let db: Db;

const run = (req: Request) => Auth(req, { ...authConfig(), secret: SECRET, trustHost: true, basePath: '/api/auth' });
async function read(token: Record<string, unknown>) {
  const t = await encode({ token, secret: SECRET, salt: NAME });
  const res = await run(new Request(`${DASH}/api/auth/session`, { headers: { cookie: `${NAME}=${t}` } }));
  expect(res.status).toBe(200);
  const cleared = res.headers.getSetCookie().some((c) => c.startsWith(`${NAME}=;`) || /max-age=0/i.test(c) || /expires=thu, 01 jan 1970/i.test(c));
  return { user: ((await res.json()) as { user?: Record<string, unknown> } | null)?.user ?? null, cleared };
}

beforeAll(async () => {
  db = await createTestDb();
  h.db = db;
  delete process.env.AUTH_URL;
  const d = new Date('2020-01-01');
  await db.insert(users).values([
    { id: 7, login: 'zed', ghCreatedAt: d },
    { id: 1_000_000_000_000_001, login: 'gl-only', ghCreatedAt: d },
  ]);
  await db.insert(providerAccounts).values([
    { userId: 7, provider: 'github', providerAccountId: '7', login: 'zed', accountCreatedAt: d },
    { userId: 1_000_000_000_000_001, provider: 'gitlab', providerAccountId: '7', login: 'gl-only', accountCreatedAt: d },
  ]);
});

describe('older sessions', () => {
  it('an old session of a user with the same GitHub account reads as that GitHub sign-in', async () => {
    const r = await read({ uid: 7, login: 'zed', sub: '7' });
    expect(r.user).toMatchObject({ id: 7, login: 'zed', provider: 'github', providerAccountId: '7' });
  });

  it('an old session for any other user is ended and its cookie cleared', async () => {
    for (const token of [{ uid: 1_000_000_000_000_001, login: 'gl-only' }, { uid: 99, login: 'ghost' }, { login: 'no-id' }]) {
      const r = await read(token);
      expect(r.user, JSON.stringify(token)).toBeNull();
      expect(r.cleared, JSON.stringify(token)).toBe(true);
    }
  });

  it('a new session keeps its sign-in account', async () => {
    const r = await read({ uid: 1_000_000_000_000_001, login: 'gl-only', provider: 'gitlab', pid: '7' });
    expect(r.user).toMatchObject({ id: 1_000_000_000_000_001, provider: 'gitlab', providerAccountId: '7' });
  });
});
