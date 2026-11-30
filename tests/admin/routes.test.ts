import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { ensureAdmin } from '../helpers/admins';
import type { Db } from '@/db/client';
import { abuseReports, auditLog, reservedNames, users } from '@/db/schema';
import { ADMIN, makeDeps, mkLivePod, mkPod, mkReport, mkUser, podByName } from './helpers';

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, deps: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import * as reportTakedown from '@/app/api/admin/reports/[id]/takedown/route';
import * as reportDismiss from '@/app/api/admin/reports/[id]/dismiss/route';
import * as podTakedown from '@/app/api/admin/pods/[name]/takedown/route';
import * as podRelease from '@/app/api/admin/pods/[name]/release/route';
import * as podRestore from '@/app/api/admin/pods/[name]/restore/route';
import * as podResync from '@/app/api/admin/pods/[name]/resync/route';
import * as nsApprove from '@/app/api/admin/ns-requests/[id]/approve/route';
import * as nsReject from '@/app/api/admin/ns-requests/[id]/reject/route';
import * as mxApprove from '@/app/api/admin/mx-requests/[id]/approve/route';
import * as mxReject from '@/app/api/admin/mx-requests/[id]/reject/route';
import * as nameApprove from '@/app/api/admin/name-requests/[id]/approve/route';
import * as nameReject from '@/app/api/admin/name-requests/[id]/reject/route';
import * as userLimit from '@/app/api/admin/users/[id]/limit/route';
import * as userBan from '@/app/api/admin/users/[id]/ban/route';
import * as userUnban from '@/app/api/admin/users/[id]/unban/route';
import * as userDelete from '@/app/api/admin/users/[id]/delete/route';
import * as reservedAdd from '@/app/api/admin/reserved/route';
import * as reservedRemove from '@/app/api/admin/reserved/[name]/remove/route';

const ORIGIN = 'http://localhost:3000';
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

const ROUTES: [string, Handler, Record<string, string>, unknown][] = [
  ['reports/1/takedown', reportTakedown.POST as Handler, { id: '1' }, { note: 'Phishing' }],
  ['reports/1/dismiss', reportDismiss.POST as Handler, { id: '1' }, { note: 'Fine' }],
  ['pods/x/takedown', podTakedown.POST as Handler, { name: 'xyz' }, { note: 'Phishing' }],
  ['pods/x/release', podRelease.POST as Handler, { name: 'xyz' }, { note: 'Owner asked' }],
  ['pods/x/restore', podRestore.POST as Handler, { name: 'xyz' }, { note: 'Appeal accepted' }],
  ['pods/x/resync', podResync.POST as Handler, { name: 'xyz' }, {}],
  ['ns-requests/1/approve', nsApprove.POST as Handler, { id: '1' }, {}],
  ['ns-requests/1/reject', nsReject.POST as Handler, { id: '1' }, { note: 'No' }],
  ['mx-requests/1/approve', mxApprove.POST as Handler, { id: '1' }, {}],
  ['mx-requests/1/reject', mxReject.POST as Handler, { id: '1' }, { note: 'No' }],
  ['name-requests/1/approve', nameApprove.POST as Handler, { id: '1' }, {}],
  ['name-requests/1/reject', nameReject.POST as Handler, { id: '1' }, { note: 'No' }],
  ['users/1/limit', userLimit.POST as Handler, { id: '1' }, { limit: 3, reason: 'Because' }],
  ['users/1/ban', userBan.POST as Handler, { id: '1' }, { note: 'Spam' }],
  ['users/1/unban', userUnban.POST as Handler, { id: '1' }, { note: 'Appeal' }],
  ['users/1/delete', userDelete.POST as Handler, { id: '1' }, { note: 'Asked by privacy@' }],
  ['reserved', reservedAdd.POST as Handler, {}, { name: 'abc', action: 'add', reason: 'Because', match: 'exact' }],
  ['reserved/x/remove', reservedRemove.POST as Handler, { name: 'xyz' }, { note: 'No longer needed' }],
];

let db: Db;
let deps: ReturnType<typeof makeDeps>;

function call(handler: Handler, params: Record<string, string>, body: unknown, o: { origin?: string | null; ct?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': o.ct ?? 'application/json' };
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  return handler(new Request(ORIGIN + '/api/admin/x', { method: 'POST', headers, body: JSON.stringify(body) }), { params: Promise.resolve(params) });
}

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values({ id: ADMIN.id, login: ADMIN.login, ghCreatedAt: new Date('2020-01-01') });
  await ensureAdmin(db, ADMIN.id);
});
beforeEach(() => {
  deps = makeDeps(db);
  h.deps = deps;
  h.session = null;
  delete process.env.AUTH_URL;
});
afterEach(() => vi.unstubAllEnvs());

describe('admin routes: gate and CSRF', () => {
  it.each(ROUTES)('%s: 404 Not found without a session and for a non-admin (even with is_admin set), before CSRF', async (_n, handler, params, body) => {
    expect((await call(handler, params, body)).status).toBe(404);
    const plain = await mkUser(db, { isAdmin: true });
    h.session = { user: { id: plain.id, login: plain.login } };
    const r = await call(handler, params, body, { origin: 'https://evil.example' });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'Not found.' });
  });

  it.each(ROUTES)('%s: 403 for an admin with a foreign or missing Origin, or a non-JSON body', async (_n, handler, params, body) => {
    h.session = { user: ADMIN };
    for (const o of [{ origin: 'https://evil.example' }, { origin: null }, { ct: 'text/plain' }]) {
      const r = await call(handler, params, body, o);
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: 'Request blocked.' });
    }
  });

  it.each(ROUTES.filter(([, , p]) => Object.keys(p).length))('%s: 404 for a malformed id or name', async (_n, handler, params, body) => {
    h.session = { user: ADMIN };
    const bad = Object.fromEntries(Object.keys(params).map((k) => [k, k === 'id' ? '0x1' : '-bad-']));
    expect((await call(handler, bad, body)).status).toBe(404);
  });
});

describe('admin routes: actions', () => {
  it('takedown by report: 200 {ok:true}, pod suspended, report actioned', async () => {
    h.session = { user: ADMIN };
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const rep = await mkReport(db, p.name);
    const r = await call(reportTakedown.POST as Handler, { id: String(rep.id) }, { note: 'Phishing page' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect((await podByName(db, p.name)).status).toBe('suspended');
    expect((await db.select().from(abuseReports).where(eq(abuseReports.id, rep.id)))[0].status).toBe('actioned');
  });

  it('service errors pass through with their status and message', async () => {
    h.session = { user: ADMIN };
    const r = await call(podTakedown.POST as Handler, { name: 'nopod-here' }, { note: 'Phishing' });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'Pod not found.' });
    const u = await mkUser(db);
    await mkPod(db, u.id);
    const d = await call(userDelete.POST as Handler, { id: String(u.id) }, { note: 'Asked by privacy@' });
    expect(d.status).toBe(409);
    expect(await d.json()).toEqual({ error: 'This user still has pods. Release or delete them first.' });
  });

  it('400 on a bad body shape', async () => {
    h.session = { user: ADMIN };
    const r = await call(userLimit.POST as Handler, { id: '5' }, { limit: 'ten', reason: 'x' });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'Some fields are missing or invalid. Check the form and try again.' });
  });

  it('restore, release and delete need a reason: a missing or short one is a 400 and nothing changes', async () => {
    h.session = { user: ADMIN };
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended' });
    for (const body of [{}, { note: '' }, { note: '  ab ' }, { note: 'x'.repeat(501) }]) {
      for (const handler of [podRestore.POST, podRelease.POST]) {
        const r = await call(handler as Handler, { name: p.name }, body);
        expect(r.status).toBe(400);
      }
      expect((await call(userDelete.POST as Handler, { id: String(u.id) }, body)).status).toBe(400);
    }
    expect((await podByName(db, p.name)).status).toBe('suspended');
    const ok = await call(podRelease.POST as Handler, { name: p.name }, { note: 'Owner asked by email' });
    expect(await ok.json()).toEqual({ ok: true });
    expect(await podByName(db, p.name)).toBeUndefined();
    const audit = (await db.select().from(auditLog).where(eq(auditLog.podName, p.name))).at(-1);
    expect(audit).toMatchObject({ action: 'release', before: { reason: 'admin', note: 'Owner asked by email' } });
    const gone = await call(userDelete.POST as Handler, { id: String(u.id) }, { note: 'Asked by privacy@' });
    expect(await gone.json()).toEqual({ ok: true });
    const del = (await db.select().from(auditLog).where(eq(auditLog.action, 'user_delete'))).at(-1);
    expect(del).toMatchObject({ actor: '@boss', after: { user: u.id, note: 'Asked by privacy@' } });
  });

  it('removing a reserved override needs a reason; the audit row keeps it', async () => {
    h.session = { user: ADMIN };
    await db.insert(reservedNames).values({ name: 'route-rsv', action: 'add', reason: 'Partner', category: 'brand', match: 'exact' });
    for (const body of [{}, { note: '' }, { note: '  ab ' }, { note: 'x'.repeat(501) }]) {
      expect((await call(reservedRemove.POST as Handler, { name: 'route-rsv' }, body)).status).toBe(400);
    }
    expect(await db.select().from(reservedNames).where(eq(reservedNames.name, 'route-rsv'))).toHaveLength(1);
    const ok = await call(reservedRemove.POST as Handler, { name: 'route-rsv' }, { note: 'Partner gave it up' });
    expect(await ok.json()).toEqual({ ok: true });
    const row = (await db.select().from(auditLog).where(and(eq(auditLog.podName, 'route-rsv'), eq(auditLog.action, 'reserved_remove'))))[0];
    expect(row).toMatchObject({ before: { name: 'route-rsv', category: 'brand', reason: 'Partner' }, after: { note: 'Partner gave it up' } });
  });

  it('add stores the category in its column', async () => {
    h.session = { user: ADMIN };
    const r = await call(reservedAdd.POST as Handler, {}, { name: 'route-add', action: 'add', category: 'generic', reason: 'Common word', match: 'exact' });
    expect(await r.json()).toEqual({ ok: true });
    expect((await db.select().from(reservedNames).where(eq(reservedNames.name, 'route-add')))[0]).toMatchObject({ category: 'generic', reason: 'Common word' });
  });

  it('delete refuses a banned user with 409 and a plain message', async () => {
    h.session = { user: ADMIN };
    const u = await mkUser(db, { bannedAt: new Date(), banReason: 'spam' });
    const r = await call(userDelete.POST as Handler, { id: String(u.id) }, { note: 'Asked by privacy@' });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'Lift the ban first, with a reason.' });
  });

  it('restore keeps the reason in the audit row', async () => {
    h.session = { user: ADMIN };
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id, { status: 'suspended' });
    const r = await call(podRestore.POST as Handler, { name: p.name }, { note: 'Appeal accepted' });
    expect(await r.json()).toEqual({ ok: true, status: 'active' });
    const row = (await db.select().from(auditLog).where(and(eq(auditLog.podName, p.name), eq(auditLog.action, 'restore'))))[0];
    expect(row.after).toMatchObject({ status: 'pending', note: 'Appeal accepted' });
  });

  it('resync returns the outcome; set limit returns ok', async () => {
    h.session = { user: ADMIN };
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending' });
    const r = await call(podResync.POST as Handler, { name: p.name }, {});
    expect(await r.json()).toEqual({ ok: true, status: 'active', dnsError: null });
    const l = await call(userLimit.POST as Handler, { id: String(u.id) }, { limit: null, reason: 'Back to default' });
    expect(await l.json()).toEqual({ ok: true });
  });
});
