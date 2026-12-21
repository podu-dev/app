import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { ensureAdmin } from '../helpers/admins';
import { RecordingMailer } from '@/lib/mail/types';
import { auditLog, mxRequests, nameRequests, nsRequests, pods, reservedNames, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { ADMIN, makeDeps, mkLivePod, mkPod, mkUser, podByName } from '../admin/helpers';
import { cleanText } from '@/lib/text';

/**
 * A NUL (or another C0 control) in free text reached a text/jsonb column and Postgres
 * answered 22021 → 500. Free text now drops C0 controls other than tab, newline and CR (as abuse report details do)
 * before the length rules; names, hosts and provider names keep refusing them with a 400.
 */

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, deps: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));
vi.mock('@/lib/security/recaptcha', () => ({ verifyRecaptcha: vi.fn(async () => ({ ok: true, score: 0.9 })), verifyRecaptchaV2: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/net/doh', () => ({ resolves: vi.fn(async () => true) }));

import { POST as NS_POST } from '@/app/api/ns-requests/route';
import { POST as NAME_POST } from '@/app/api/name-requests/route';
import { POST as MX_POST } from '@/app/api/mx-requests/route';
import * as podTakedown from '@/app/api/admin/pods/[name]/takedown/route';
import * as userBan from '@/app/api/admin/users/[id]/ban/route';
import * as userLimit from '@/app/api/admin/users/[id]/limit/route';
import * as reservedAdd from '@/app/api/admin/reserved/route';
import * as nsReject from '@/app/api/admin/ns-requests/[id]/reject/route';

const ORIGIN = 'http://localhost:3000';
const DIRTY = 'Mail\u0000 and\u0007 sub\u001b-names\tfor\r\nmy project';
const CLEAN = 'Mail and sub-names\tfor\r\nmy project';
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
let db: Db;

const post = (handler: Handler, body: unknown, params: Record<string, string> = {}) =>
  handler(new Request(`${ORIGIN}/api/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }), {
    params: Promise.resolve(params),
  });
const postPlain = (handler: (req: Request) => Promise<Response>, body: unknown) =>
  handler(new Request(`${ORIGIN}/api/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }));

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values({ id: ADMIN.id, login: ADMIN.login, ghCreatedAt: new Date('2020-01-01') });
  await ensureAdmin(db, ADMIN.id);
});
beforeEach(() => {
  h.deps = { ...makeDeps(db), mailer: new RecordingMailer(), reservedCacheMs: 0 };
  h.session = null;
  vi.stubEnv('PRELAUNCH', '');
  vi.stubEnv('AUTH_SECRET', 'test-auth-secret');
  delete process.env.AUTH_URL;
});
afterEach(() => vi.unstubAllEnvs());

describe('cleanText', () => {
  it('drops C0 controls except tab, newline and CR, then trims; non-strings are empty', () => {
    expect(cleanText(`  ${DIRTY}\u0000 `)).toBe(CLEAN);
    expect(cleanText('\u0000\u0001')).toBe('');
    expect(cleanText(undefined)).toBe('');
    expect(cleanText(42)).toBe('');
  });
});

describe('user free text with control characters: stored without them, never a 500', () => {
  async function owner() {
    const u = await mkUser(db, { ghCreatedAt: new Date('2020-01-01') });
    h.session = { user: { id: u.id, login: u.login } };
    return u;
  }

  it('POST /api/ns-requests: reason', async () => {
    const u = await owner();
    const p = await mkLivePod(h.deps as ReturnType<typeof makeDeps>, u.id);
    const r = await postPlain(NS_POST, { podName: p.name, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: DIRTY });
    expect(r.status).toBe(201);
    const [row] = await db.select().from(nsRequests).where(eq(nsRequests.podId, p.id));
    expect(row.reason).toBe(CLEAN);
  });

  it('POST /api/ns-requests: a reason of only control characters is a 400', async () => {
    const u = await owner();
    const p = await mkLivePod(h.deps as ReturnType<typeof makeDeps>, u.id);
    const r = await postPlain(NS_POST, { podName: p.name, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: '\u0000'.repeat(20) });
    expect(r.status).toBe(400);
  });

  it('POST /api/name-requests: reason', async () => {
    await owner();
    const r = await postPlain(NAME_POST, { name: 'ab', reason: DIRTY, recaptchaToken: 'tok' });
    expect(r.status).toBe(201);
    const [row] = await db.select().from(nameRequests).where(eq(nameRequests.name, 'ab'));
    expect(row.reason).toBe(CLEAN);
  });

  it('POST /api/mx-requests: reason cleaned; a control character in the provider name is a 400', async () => {
    const u = await owner();
    const p = await mkPod(db, u.id, { host: 'server', records: { '@': { A: ['8.8.8.8'] } }, status: 'active' });
    const mail = [{ priority: 10, host: 'mx.example.com' }];
    expect((await postPlain(MX_POST, { podName: p.name, mailServers: mail, provider: 'Fast\u0000mail', reason: 'Mail for my own project' })).status).toBe(400);
    const r = await postPlain(MX_POST, { podName: p.name, mailServers: mail, provider: 'Fastmail', reason: DIRTY });
    expect(r.status).toBe(201);
    const [row] = await db.select().from(mxRequests).where(eq(mxRequests.podId, p.id));
    expect(row.reason).toBe(CLEAN);
  });
});

describe('admin free text with control characters: stored without them, never a 500', () => {
  beforeEach(() => {
    h.session = { user: ADMIN };
  });

  it('takedown note', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(h.deps as ReturnType<typeof makeDeps>, u.id);
    const r = await post(podTakedown.POST as Handler, { note: DIRTY }, { name: p.name });
    expect(r.status).toBe(200);
    expect((await podByName(db, p.name)).status).toBe('suspended');
    const [a] = await db.select().from(auditLog).where(eq(auditLog.podName, p.name));
    expect(JSON.stringify(a)).not.toMatch(/\\u0000/);
  });

  it('ban note', async () => {
    const u = await mkUser(db);
    expect((await post(userBan.POST as Handler, { note: DIRTY }, { id: String(u.id) })).status).toBe(200);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row.banReason).toBe(CLEAN);
  });

  it('pod limit reason', async () => {
    const u = await mkUser(db);
    expect((await post(userLimit.POST as Handler, { limit: 8, reason: DIRTY }, { id: String(u.id) })).status).toBe(200);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row.podLimitReason).toBe(CLEAN);
  });

  it('reserved-name reason', async () => {
    expect((await post(reservedAdd.POST as Handler, { name: 'ctlres', action: 'add', reason: 'Brand\u0000 name', match: 'exact' })).status).toBe(200);
    const [row] = await db.select().from(reservedNames).where(eq(reservedNames.name, 'ctlres'));
    expect(row.reason).toBe('Brand name');
  });

  it('an optional reject note (blank after cleaning reads as none; otherwise cleaned)', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(h.deps as ReturnType<typeof makeDeps>, u.id);
    const [ns] = await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'For my own mail', status: 'open', createdAt: new Date() }).returning();
    const r = await post(nsReject.POST as Handler, { note: DIRTY }, { id: String(ns.id) });
    expect(r.status).toBe(200);
    const [row] = await db.select().from(nsRequests).where(eq(nsRequests.id, ns.id));
    expect(row.decisionNote).toBe(CLEAN);
    await db.update(pods).set({ status: 'active' }).where(eq(pods.id, p.id));
  });
});
