import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { announcements, auditLog, users } from '@/db/schema';
import { MESSAGES } from '@/lib/announcements/rules';
import { createTestDb } from '../helpers/db';
import { ensureAdmin } from '../helpers/admins';
import { ADMIN, makeDeps, mkUser } from './helpers';

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, deps: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import * as create from '@/app/api/admin/announcements/route';
import * as one from '@/app/api/admin/announcements/[id]/route';
import * as toggle from '@/app/api/admin/announcements/[id]/toggle/route';

const ORIGIN = 'http://localhost:3000';
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

const form = (over: Record<string, unknown> = {}) => ({
  kind: 'bar',
  tone: 'info',
  title: 'Planned maintenance',
  body: 'A short pause on Sunday.',
  linkText: 'Details',
  linkUrl: 'https://www.podu.dev/status',
  where: 'both',
  audience: 'everyone',
  enabled: true,
  startsAt: '2027-03-05T08:00',
  endsAt: '2027-03-05T10:00',
  showOnce: false,
  ...over,
});

let db: Db;
const revalidate = vi.fn();

function call(handler: unknown, method: string, params: Record<string, string>, body: unknown, o: { origin?: string | null; ct?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': o.ct ?? 'application/json' };
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  return (handler as Handler)(new Request(ORIGIN + '/api/admin/announcements', { method, headers, body: JSON.stringify(body) }), { params: Promise.resolve(params) });
}
const audits = () => db.select().from(auditLog).orderBy(asc(auditLog.id));
async function mk(over: Record<string, unknown> = {}) {
  h.session = { user: ADMIN };
  const r = await call(create.POST, 'POST', {}, form(over));
  expect(r.status).toBe(200);
  return ((await r.json()) as { announcement: { id: number } }).announcement.id;
}

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values({ id: ADMIN.id, login: ADMIN.login, ghCreatedAt: new Date('2020-01-01') });
  await ensureAdmin(db, ADMIN.id);
});
beforeEach(async () => {
  await db.delete(announcements);
  await db.delete(auditLog);
  revalidate.mockClear();
  h.deps = { ...makeDeps(db), revalidate };
  h.session = null;
  delete process.env.AUTH_URL;
});
afterEach(() => vi.unstubAllEnvs());

const ROUTES: [string, unknown, string, Record<string, string>, unknown][] = [
  ['POST announcements', create.POST, 'POST', {}, form()],
  ['PATCH announcements/1', one.PATCH, 'PATCH', { id: '1' }, form()],
  ['DELETE announcements/1', one.DELETE, 'DELETE', { id: '1' }, {}],
  ['POST announcements/1/toggle', toggle.POST, 'POST', { id: '1' }, { enabled: true }],
];

describe('admin announcement routes: gate and CSRF', () => {
  it.each(ROUTES)('%s: 404 Not found signed out and for a non-admin (even with is_admin set); nothing is written', async (_n, handler, method, params, body) => {
    expect((await call(handler, method, params, body)).status).toBe(404);
    const plain = await mkUser(db, { isAdmin: true });
    h.session = { user: { id: plain.id, login: plain.login } };
    const r = await call(handler, method, params, body);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'Not found.' });
    expect(await db.select().from(announcements)).toHaveLength(0);
  });

  it.each(ROUTES)('%s: 403 for an admin with a foreign or missing Origin, or a non-JSON body', async (_n, handler, method, params, body) => {
    h.session = { user: ADMIN };
    for (const o of [{ origin: 'https://evil.example' }, { origin: null }, { ct: 'text/plain' }]) {
      const r = await call(handler, method, params, body, o);
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: 'Request blocked.' });
    }
    expect(await db.select().from(announcements)).toHaveLength(0);
  });

  it.each(ROUTES.filter(([, , , p]) => 'id' in p))('%s: 404 for a malformed or unknown id', async (_n, handler, method, _p, body) => {
    h.session = { user: ADMIN };
    for (const id of ['0x1', '-1', 'abc', '0']) expect((await call(handler, method, { id }, body)).status).toBe(404);
    const r = await call(handler, method, { id: '999999' }, body);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'No such announcement.' });
  });
});

describe('POST /api/admin/announcements', () => {
  it('creates the message, audits it and refreshes the cache', async () => {
    h.session = { user: ADMIN };
    const r = await call(create.POST, 'POST', {}, form());
    expect(r.status).toBe(200);
    const out = (await r.json()) as { ok: boolean; announcement: Record<string, unknown> };
    expect(out.ok).toBe(true);
    expect(out.announcement).toMatchObject({ kind: 'bar', title: 'Planned maintenance', startsAt: '2027-03-05T08:00:00.000Z', endsAt: '2027-03-05T10:00:00.000Z' });
    const rows = await db.select().from(announcements);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: 'Planned maintenance', createdBy: 'boss', enabled: true });
    expect((await audits()).map((a) => a.action)).toEqual(['announcement_create']);
    expect(revalidate).toHaveBeenCalledWith('announcements');
  });

  it('400 with a message per field; nothing is written', async () => {
    h.session = { user: ADMIN };
    const r = await call(create.POST, 'POST', {}, form({ kind: 'banner', title: '', body: 'x'.repeat(301), linkUrl: 'http://example.com', endsAt: '2027-03-05T07:00' }));
    expect(r.status).toBe(400);
    const out = (await r.json()) as { error: string; fields: Record<string, string> };
    expect(out.fields).toEqual({ kind: MESSAGES.kind, title: MESSAGES.title, body: MESSAGES.body, linkUrl: MESSAGES.linkUrl });
    expect(typeof out.error).toBe('string');
    expect(out.error.length).toBeGreaterThan(0);
    expect(await db.select().from(announcements)).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
  });

  it('the link must be https: http, javascript and data addresses are refused', async () => {
    h.session = { user: ADMIN };
    for (const linkUrl of ['http://www.podu.dev', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://x.example', '//evil.example']) {
      const r = await call(create.POST, 'POST', {}, form({ linkUrl }));
      expect(r.status, linkUrl).toBe(400);
      expect(((await r.json()) as { fields: Record<string, string> }).fields).toEqual({ linkUrl: MESSAGES.linkUrl });
    }
    expect(await db.select().from(announcements)).toHaveLength(0);
  });

  it('the end must be after the start (the error is on the end)', async () => {
    h.session = { user: ADMIN };
    const r = await call(create.POST, 'POST', {}, form({ endsAt: '2027-03-05T08:00' }));
    expect(r.status).toBe(400);
    expect(((await r.json()) as { fields: Record<string, string> }).fields).toEqual({ endsAt: MESSAGES.order });
  });

  it('a body that is not an object is a plain 400', async () => {
    h.session = { user: ADMIN };
    for (const body of [null, [], 'text', 3]) {
      const r = await call(create.POST, 'POST', {}, body);
      expect(r.status).toBe(400);
      expect(await r.json()).toHaveProperty('error');
    }
  });
});

describe('PATCH /api/admin/announcements/[id]', () => {
  it('saves a full edit and audits it', async () => {
    const id = await mk();
    const r = await call(one.PATCH, 'PATCH', { id: String(id) }, form({ title: 'New words', kind: 'popup', showOnce: true }));
    expect(r.status).toBe(200);
    const [row] = await db.select().from(announcements).where(eq(announcements.id, id));
    expect(row).toMatchObject({ title: 'New words', kind: 'popup', showOnce: true });
    expect((await audits()).map((a) => a.action)).toEqual(['announcement_create', 'announcement_update']);
  });

  it('400 with fields on a bad edit; the row stays as it was', async () => {
    const id = await mk();
    const r = await call(one.PATCH, 'PATCH', { id: String(id) }, form({ linkUrl: 'http://plain.example', linkText: '' }));
    expect(r.status).toBe(400);
    expect(((await r.json()) as { fields: Record<string, string> }).fields).toEqual({ linkUrl: MESSAGES.linkUrl });
    const [row] = await db.select().from(announcements).where(eq(announcements.id, id));
    expect(row.linkUrl).toBe('https://www.podu.dev/status');
  });
});

describe('POST /api/admin/announcements/[id]/toggle', () => {
  it('switches off and on, one audit row each; the same state again writes nothing', async () => {
    const id = await mk();
    const off = await call(toggle.POST, 'POST', { id: String(id) }, { enabled: false });
    expect(off.status).toBe(200);
    expect(((await off.json()) as { announcement: { enabled: boolean } }).announcement.enabled).toBe(false);
    expect((await call(toggle.POST, 'POST', { id: String(id) }, { enabled: false })).status).toBe(200);
    expect((await call(toggle.POST, 'POST', { id: String(id) }, { enabled: true })).status).toBe(200);
    const rows = await audits();
    expect(rows.map((a) => a.action)).toEqual(['announcement_create', 'announcement_off', 'announcement_on']);
    expect(rows[1]).toMatchObject({ actor: '@boss', before: { enabled: true }, after: { enabled: false } });
  });

  it('400 unless enabled is a boolean', async () => {
    const id = await mk();
    for (const body of [{}, { enabled: 'yes' }, { enabled: 1 }, { enabled: null }]) {
      expect((await call(toggle.POST, 'POST', { id: String(id) }, body)).status).toBe(400);
    }
    expect((await audits()).map((a) => a.action)).toEqual(['announcement_create']);
  });
});

describe('DELETE /api/admin/announcements/[id]', () => {
  it('deletes, audits with what it said, and a second delete is a 404', async () => {
    const id = await mk();
    const r = await call(one.DELETE, 'DELETE', { id: String(id) }, {});
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(await db.select().from(announcements)).toHaveLength(0);
    const last = (await audits()).at(-1);
    expect(last).toMatchObject({ action: 'announcement_delete', before: { title: 'Planned maintenance' }, after: null });
    const again = await call(one.DELETE, 'DELETE', { id: String(id) }, {});
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual({ error: 'No such announcement.' });
  });
});
