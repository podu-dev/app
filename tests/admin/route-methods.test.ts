import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { ensureAdmin } from '../helpers/admins';
import { ADMIN } from './helpers';

/**
 * An admin route answered a non-admin's GET with Next's 405 (and OPTIONS with 204 +
 * Allow), which tells outsiders the route exists. Every admin route now answers every method with the same 404 for
 * anyone who isn't an admin; an admin gets 405 for a method the route doesn't use.
 */

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, deps: {} as unknown }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

const ROOT = 'src/app/api/admin';
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
/** The methods a route really uses, when not POST alone. */
const USED: Record<string, readonly string[]> = {
  'mail/callback/route.ts': ['GET'],
  'announcements/[id]/route.ts': ['PATCH', 'DELETE'],
};
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? routeFiles(p) : n === 'route.ts' ? [p] : [];
  });
}
const FILES = routeFiles(ROOT).map((f) => relative(ROOT, f));
const load = (file: string) => import(`../../src/app/api/admin/${file.replace(/\.ts$/, '')}`) as Promise<Record<string, unknown>>;
const call = (fn: unknown, method: string) =>
  (fn as Handler)(new Request('http://localhost:3000/api/admin/x', { method, headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' }, body: ['GET', 'OPTIONS'].includes(method) ? undefined : '{}' }), {
    params: Promise.resolve({ id: '1', name: 'xyz' }),
  });

beforeAll(async () => {
  const db = await createTestDb();
  await ensureAdmin(db, ADMIN.id, ADMIN.login);
  h.deps = { db };
});
beforeEach(() => {
  h.session = null;
});

describe('every admin route answers every method', () => {
  it('finds the admin routes', () => {
    expect(FILES.length).toBeGreaterThanOrEqual(22);
  });

  it.each(FILES)('%s exports GET, POST, PUT, PATCH, DELETE and OPTIONS', async (file) => {
    const mod = await load(file);
    for (const m of METHODS) expect(typeof mod[m], `${file} ${m}`).toBe('function');
  });

  it.each(FILES)('%s: 404 {error:"Not found."} for every method, signed out and for a non-admin', async (file) => {
    const mod = await load(file);
    for (const session of [null, { user: { id: 77, login: 'someone' } }]) {
      h.session = session;
      for (const m of METHODS) {
        const r = await call(mod[m], m);
        expect(r.status, `${file} ${m}`).toBe(404);
        expect(await r.json()).toEqual({ error: 'Not found.' });
      }
    }
  });

  it.each(FILES)('%s: an admin gets 405 for the methods the route does not use', async (file) => {
    h.session = { user: ADMIN };
    const mod = await load(file);
    const used = USED[file] ?? ['POST'];
    for (const m of METHODS.filter((x) => !used.includes(x))) {
      const r = await call(mod[m], m);
      expect(r.status, `${file} ${m}`).toBe(405);
    }
  });
});
