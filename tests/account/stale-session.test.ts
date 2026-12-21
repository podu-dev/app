import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { nameRequests, nsRequests, mxRequests, pods, users } from '@/db/schema';
import { deleteUserAccount } from '@/lib/account/delete';
import { claimPod, podLimitFor } from '@/lib/pods/service';
import { listMyPods } from '@/lib/pods/queries';
import { createNameRequest, listMyNameRequests } from '@/lib/requests/names';
import { createNsRequest, listMyNsRequests } from '@/lib/requests/ns';
import { createMxRequest, listMyMxRequests } from '@/lib/requests/mx';
import { createTestDb } from '../helpers/db';
import { makeDeps, mkPod, mkUser, nm } from '../admin/helpers';

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});

// A JWT on another device outlives the user row: every write must refuse it and nothing may be recreated.
describe('a session left on another device after self-delete', () => {
  it('cannot claim, request a name, NS or MX, and My Pods data reads empty', async () => {
    const deps = makeDeps(db);
    const u = await mkUser(db);
    const other = await mkUser(db);
    const theirs = await mkPod(db, other.id);
    const user = { id: u.id, login: u.login };
    expect(await deleteUserAccount(deps, u.id, { by: 'self', confirm: u.login })).toEqual({ ok: true });

    const claim = await claimPod(deps, user, { name: nm('stale') });
    expect(claim).toMatchObject({ ok: false, status: 403 });
    const nr = await createNameRequest(deps, user, { name: nm('stale'), reason: 'a good reason here' });
    expect(nr.ok).toBe(false);
    const ns = await createNsRequest(deps, user, { podName: theirs.name, nameservers: ['ns1.example.net', 'ns2.example.net'], reason: 'reason text here' }, async () => true);
    expect(ns).toMatchObject({ ok: false, status: 403 });
    const mx = await createMxRequest(deps, user, { podName: theirs.name, mailServers: [{ priority: 10, host: 'mx.example.net' }], provider: 'Zoho Mail', reason: 'reason text here' });
    expect(mx).toMatchObject({ ok: false, status: 403 });

    expect(await db.select().from(users).where(eq(users.id, u.id))).toEqual([]);
    expect(await db.select().from(pods).where(eq(pods.userId, u.id))).toEqual([]);
    expect(await db.select().from(nameRequests).where(eq(nameRequests.userId, u.id))).toEqual([]);
    expect(await db.select().from(nsRequests).where(eq(nsRequests.podId, theirs.id))).toEqual([]);
    expect(await db.select().from(mxRequests).where(eq(mxRequests.podId, theirs.id))).toEqual([]);

    expect(await listMyPods(deps, user)).toEqual([]);
    expect(await listMyNameRequests(deps, user)).toEqual([]);
    expect(await listMyNsRequests(deps, user)).toEqual([]);
    expect(await listMyMxRequests(deps, user)).toEqual([]);
    expect(await podLimitFor(deps, u.id)).toBe(15);
  });
});
