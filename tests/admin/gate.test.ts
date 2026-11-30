import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { addAdminRow, ensureAdmin, testAdminToken } from '../helpers/admins';
import { jar } from '../helpers/admin-cookie';
import type { Db } from '@/db/client';
import { providerAccounts, users } from '@/db/schema';
import { hashToken } from '@/lib/admin/session';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { flowCookie } from '@/lib/mail/oauth';
import { newKey } from '../mail/fake-microsoft';

type User = { id: number; login: string; provider?: string; providerAccountId?: string };
const h = vi.hoisted(() => ({ session: null as null | { user: User }, deps: null as unknown, passed: [] as string[] }));

class Redirect extends Error {}
class NotFound extends Error {}

vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session), signIn: vi.fn(), signOut: vi.fn() }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps, dnsProvider: () => (h.deps as { dns: unknown }).dns, backupStore: () => null }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
  permanentRedirect: (url: string) => {
    throw new Redirect(url);
  },
  notFound: () => {
    throw new NotFound('NEXT_NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/admin',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/auth/require', async (orig) => {
  const real = await orig<typeof import('@/lib/auth/require')>();
  return {
    ...real,
    requireAdminPage: async (path: string) => {
      const u = await real.requireAdminPage(path);
      h.passed.push(path);
      return u;
    },
  };
});

const ADMIN = { id: 1, login: 'boss' };
const SECOND = { id: 2, login: 'second' };
const PLAIN = { id: 77, login: 'someone' };
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'] as const;
const ORIGIN = 'http://localhost:3000';
const GATE_404 = { error: 'Not found.' };

function find(dir: string, file: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? find(p, file) : n === file ? [p] : [];
  });
}
const ROUTE_ROOT = 'src/app/api/admin';
const PAGE_ROOT = 'src/app/(dash)/admin';
const ROUTE_FILES = find(ROUTE_ROOT, 'route.ts').map((f) => relative(ROUTE_ROOT, f).replace(/\.ts$/, ''));
const PAGE_FILES = find(PAGE_ROOT, 'page.tsx').map((f) => relative(PAGE_ROOT, f).replace(/\.tsx$/, ''));

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const load = (path: string) => import( resolve(path));
const loadRoute = (f: string) => load(`${ROUTE_ROOT}/${f}.ts`) as Promise<Record<string, unknown>>;
const loadPage = (f: string) => load(`${PAGE_ROOT}/${f}.tsx`) as Promise<{ default: (p: unknown) => Promise<unknown> }>;
const handlers = async (f: string) => {
  const mod = await loadRoute(f);
  return METHODS.filter((m) => typeof mod[m] === 'function').map((m) => [m, mod[m] as Handler] as const);
};

const call = (fn: Handler, method: string, o: { origin?: boolean; cookie?: string } = {}) =>
  fn(
    new Request(`${ORIGIN}/api/admin/x`, {
      method,
      headers: { ...(o.origin === false ? {} : { origin: ORIGIN }), 'content-type': 'application/json', ...(o.cookie ? { cookie: o.cookie } : {}) },
      body: ['GET', 'HEAD', 'OPTIONS'].includes(method) ? undefined : JSON.stringify({ note: 'A note', limit: 3, reason: 'Because' }),
    }),
    { params: Promise.resolve({ id: '1', name: 'xyz' }) },
  );

const isGate404 = async (r: Response) => r.status === 404 && JSON.stringify(await r.clone().json().catch(() => null)) === JSON.stringify(GATE_404);
const props = { params: Promise.resolve({ id: '1', name: 'xyz' }), searchParams: Promise.resolve({}) };

async function pageOutcome(f: string): Promise<'redirect' | 'not-found' | 'passed' | 'other'> {
  h.passed = [];
  const { default: Page } = await loadPage(f);
  try {
    await Page(props);
  } catch (e) {
    if (h.passed.length) return 'passed';
    if (e instanceof Redirect) return 'redirect';
    if (e instanceof NotFound) return 'not-found';
    return 'other';
  }
  return h.passed.length ? 'passed' : 'other';
}

let db: Db;
const ADMIN_TOKEN = () => testAdminToken(ADMIN.id);

const OUTSIDERS: [string, () => void][] = [
  ['signed out', () => (h.session = null)],
  ['a signed-in non-admin carrying the admin cookie', () => (h.session = { user: PLAIN })],
  ['a forged JWT with the admin uid, provider and account id, but no admin cookie', () => ((h.session = { user: ADMIN }), (jar.session = null))],
  ['a forged JWT with the admin uid and a made-up cookie', () => ((h.session = { user: ADMIN }), (jar.session = 'B'.repeat(43)))],
  ["admin A's cookie with admin B's JWT", () => (h.session = { user: SECOND })],
  ['the admin through a linked GitLab account, with the admin cookie', () => (h.session = { user: { ...ADMIN, provider: 'gitlab', providerAccountId: '9901' } })],
];

beforeAll(async () => {
  db = await createTestDb();
  await ensureAdmin(db, ADMIN.id, ADMIN.login);
  await db.insert(users).values([
    { id: SECOND.id, login: SECOND.login, ghCreatedAt: new Date('2020-01-01') },
    { id: PLAIN.id, login: PLAIN.login, ghCreatedAt: new Date('2020-01-01') },
  ]);
  await db.insert(providerAccounts).values({ userId: ADMIN.id, provider: 'gitlab', providerAccountId: '9901', login: 'boss-gl', accountCreatedAt: new Date('2020-01-01') });
  await addAdminRow(db, SECOND.id);
  await db.execute(sql`insert into admin_sessions (token_hash, provider, provider_account_id, expires_at, last_seen_at) values (${hashToken('C'.repeat(43))}, 'github', '2', 'infinity', 'infinity')`);
  h.deps = { db, dns: new FakeDnsProvider(), mailer: new RecordingMailer(), now: () => new Date(), reservedCacheMs: 0 };
});
beforeEach(() => {
  vi.unstubAllEnvs();
  h.session = null;
  jar.session = ADMIN_TOKEN();
  delete process.env.AUTH_URL;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the lists come from the filesystem', () => {
  it('finds every admin route and page', () => {
    expect(ROUTE_FILES.length).toBeGreaterThanOrEqual(25);
    expect(PAGE_FILES.length).toBeGreaterThanOrEqual(15);
    expect(ROUTE_FILES).toContain('mail/connect/route');
    expect(ROUTE_FILES).toContain('mail/callback/route');
  });
});

describe.each(ROUTE_FILES)('route %s', (file) => {
  it.each(OUTSIDERS)('%s: 404 {error:"Not found."} on every exported method', async (_n, setup) => {
    const list = await handlers(file);
    expect(list.length).toBeGreaterThan(0);
    for (const [m, fn] of list) {
      setup();
      const r = await call(fn, m);
      expect(r.status, `${file} ${m}`).toBe(404);
      expect(await r.json(), `${file} ${m}`).toEqual(GATE_404);
    }
  });

  it('the admin with a live admin session gets past the gate on every method', async () => {
    const k = newKey();
    vi.stubEnv('MAIL_TOKEN_KEY', k.raw);
    const flow = flowCookie(k.key, { state: 's', verifier: 'v', adminId: ADMIN.id, adminSession: hashToken(ADMIN_TOKEN()), issuedAt: Date.now(), connectedAtMs: 0, updatedAtMs: 0 }).split(';')[0];
    for (const [m, fn] of await handlers(file)) {
      h.session = { user: ADMIN };
      jar.session = ADMIN_TOKEN();
      const r = await call(fn, m, { origin: false, cookie: file === 'mail/callback/route' && m === 'GET' ? flow : undefined });
      expect(await isGate404(r), `${file} ${m} answered ${r.status}`).toBe(false);
    }
  });
});

describe.each(PAGE_FILES)('page %s', (file) => {
  it('signed out: sent to sign in', async () => {
    h.session = null;
    expect(await pageOutcome(file)).toBe('redirect');
  });

  it.each(OUTSIDERS.slice(1))('%s: notFound()', async (_n, setup) => {
    setup();
    expect(await pageOutcome(file)).toBe('not-found');
  });

  it('the admin with a live admin session gets past the gate', async () => {
    h.session = { user: ADMIN };
    expect(await pageOutcome(file)).toBe('passed');
  });
});

describe('ending the session ends Admin on the next request', () => {
  const sample = async () => {
    const { POST } = (await loadRoute('reserved/route')) as { POST: Handler };
    h.session = { user: ADMIN };
    jar.session = ADMIN_TOKEN();
    return { route: await isGate404(await call(POST, 'POST', { origin: false })), page: await pageOutcome('page') };
  };

  it('an expired or idle session row: 404 and notFound()', async () => {
    expect(await sample()).toEqual({ route: false, page: 'passed' });
    for (const set of [sql`expires_at = now() - interval '1 second'`, sql`last_seen_at = now() - interval '3 hours'`]) {
      await db.execute(sql`update admin_sessions set ${set} where token_hash = ${hashToken(ADMIN_TOKEN())}`);
      expect(await sample()).toEqual({ route: true, page: 'not-found' });
      await db.execute(sql`update admin_sessions set expires_at = 'infinity', last_seen_at = 'infinity' where token_hash = ${hashToken(ADMIN_TOKEN())}`);
    }
    expect(await sample()).toEqual({ route: false, page: 'passed' });
  });

  it('the admins row deleted the owner way (SET LOCAL): 404 and notFound() at once', async () => {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local podu.allow_admin_change = 'on'`);
      await tx.execute(sql`delete from admins where provider = 'github' and provider_account_id = '1'`);
    });
    expect(await sample()).toEqual({ route: true, page: 'not-found' });
  });
});
