import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { dnsRecords, pods, sharedTxt, sharedTxtSync } from '@/db/schema';
import { AzureDnsProvider, type AzureConfig } from '@/lib/dns/azure';
import { runSync } from '@/lib/cron/sync';
import { DbJournal, MemoryJournal } from '@/lib/dns/journal';
import { SpaceshipDnsProvider, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { deletePod, updatePod } from '@/lib/pods/service';
import { sharedPreset, SHARED_TXT_MAX_VALUES, SHARED_TXT_TTL_DAYS } from '@/lib/pods/shared-presets';
import { addSharedTxt, removeSharedTxt } from '@/lib/pods/shared-txt';
import { bumpSharedVersion, SHARED_LEASE_MS, syncSharedTxt } from '@/lib/pods/shared-sync';
import { DAY, makeDeps, mkPod, mkUser, NOW } from '../admin/helpers';
import { spaceshipServer, TXT } from '../cron/spaceship-server';

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  deps = makeDeps(db);
  await db.delete(sharedTxt);
  await db.delete(dnsRecords);
  await db.delete(sharedTxtSync);
});

const TOKEN = '4548a860cfcb9bfe65da';
const val = (domain: string, token = TOKEN) => `vc-domain-verify=${domain},${token}`;
const vercel = sharedPreset('vercel')!;
const as = (u: { id: number; login: string }) => ({ id: u.id, login: u.login });
async function owner() {
  const u = await mkUser(db);
  const p = await mkPod(db, u.id);
  return { u, p, user: as(u) };
}

describe('value parsing attacks', () => {
  it('normalises case but never lets another pod or zone through', () => {
    expect(vercel.parse(val('ALICE.PODU.DEV'), 'alice')).toMatchObject({ ok: true, domain: 'alice.podu.dev' });
    expect(vercel.parse(val('alice.PODU.dev.'), 'alice')).toMatchObject({ ok: false });
    for (const d of ['x.evilalice.podu.dev', 'alice.podu.devx', 'alice.podu.dev.evil.com', 'evilalice.podu.dev', 'alice.podu', 'podu.dev.alice']) {
      expect(vercel.parse(val(d), 'alice'), d).toMatchObject({ ok: false });
    }
    // Unicode: homoglyph / dotless i / fullwidth dot / Cyrillic a are refused.
    for (const d of ['alıce.podu.dev', 'alice．podu.dev', 'аlice.podu.dev', 'alice.podu.dev​']) {
      expect(vercel.parse(val(d), 'alice'), JSON.stringify(d)).toMatchObject({ ok: false });
    }
    // Kelvin sign lower-cases to ASCII k: the canonical (stored) value is still for the user's own pod only.
    const k = vercel.parse(val('Kate.podu.dev'), 'kate');
    expect(k).toMatchObject({ ok: true, value: val('kate.podu.dev') });
    expect(vercel.parse(val('Kate.podu.dev'), 'alice')).toMatchObject({ ok: false });
    // Tabs and whitespace inside, quotes, commas in token, two prefixes in one value.
    for (const v of [`vc-domain-verify=alice.podu.dev,\t${TOKEN}`, `vc-domain-verify=alice.podu.dev,${TOKEN},x`, `vc-domain-verify=alice.podu.dev,${TOKEN} vc-domain-verify=bob.podu.dev,${TOKEN}`, `vc-domain-verify=alice.podu.dev,'${TOKEN}'`, `vc-domain-verify=alice.podu.dev;${TOKEN}`]) {
      expect(vercel.parse(v, 'alice'), JSON.stringify(v)).toMatchObject({ ok: false });
    }
    // Pod name passed with odd case/whitespace is normalised, not trusted.
    expect(vercel.parse(val('alice.podu.dev'), '  ALICE ')).toMatchObject({ ok: true });
  });
});

describe('authorisation', () => {
  it("another user can't remove a value by id (IDOR), neither through their own pod nor the victim's", async () => {
    const a = await owner();
    const b = await owner();
    const ra = await addSharedTxt(deps, a.user, a.p.name, 'vercel', val(`${a.p.name}.podu.dev`));
    if (!ra.ok) throw new Error(ra.error);
    expect(await removeSharedTxt(deps, b.user, b.p.name, ra.value.id)).toMatchObject({ ok: false, status: 404 });
    expect(await removeSharedTxt(deps, b.user, a.p.name, ra.value.id)).toMatchObject({ ok: false, status: 404 });
    expect(await db.select().from(sharedTxt).where(eq(sharedTxt.id, ra.value.id))).toHaveLength(1);
    expect(deps.dns.sharedValues('_vercel')).toEqual([val(`${a.p.name}.podu.dev`)]);
  });

  it("can't add a value for a pod the user does not own, even with that pod's domain", async () => {
    const a = await owner();
    const b = await owner();
    expect(await addSharedTxt(deps, b.user, a.p.name, 'vercel', val(`${a.p.name}.podu.dev`))).toMatchObject({ ok: false, status: 404 });
    expect(await addSharedTxt(deps, b.user, b.p.name, 'vercel', val(`${a.p.name}.podu.dev`))).toMatchObject({ ok: false, status: 400 });
    expect(await db.select().from(sharedTxt)).toHaveLength(0);
  });

  it('unknown or label-like preset ids are refused', async () => {
    const a = await owner();
    for (const preset of ['_vercel', 'Vercel', 'netlify', '__proto__', 'constructor']) {
      expect(await addSharedTxt(deps, a.user, a.p.name, preset, val(`${a.p.name}.podu.dev`)), preset).toMatchObject({ ok: false, status: 400 });
    }
  });
});

describe('races', () => {
  it('two concurrent adds when the set holds cap-1 values: at most the cap ends up live', async () => {
    for (let i = 0; i < SHARED_TXT_MAX_VALUES - 1; i++) {
      const { p } = await owner();
      await db.insert(sharedTxt).values({ podId: p.id, label: '_vercel', value: val(`${p.name}.podu.dev`), createdAt: NOW, expiresAt: new Date(NOW.getTime() + DAY) });
    }
    const a = await owner();
    const b = await owner();
    const rs = await Promise.all([
      addSharedTxt(deps, a.user, a.p.name, 'vercel', val(`${a.p.name}.podu.dev`)),
      addSharedTxt(deps, b.user, b.p.name, 'vercel', val(`${b.p.name}.podu.dev`)),
    ]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.select().from(sharedTxt)).toHaveLength(SHARED_TXT_MAX_VALUES);
    expect(deps.dns.sharedValues('_vercel')).toHaveLength(SHARED_TXT_MAX_VALUES);
  });

  it('add + cron expiry + pod delete at once: no expired value or deleted pod value is left published', async () => {
    const old = await owner();
    await db.insert(sharedTxt).values({ podId: old.p.id, label: '_vercel', value: val(`${old.p.name}.podu.dev`), createdAt: NOW, expiresAt: new Date(NOW.getTime() - 1) });
    deps.dns.shared.set('_vercel', new Map([[val(`${old.p.name}.podu.dev`), old.p.id]]));
    const a = await owner();
    const gone = await owner();
    const rg = await addSharedTxt(deps, gone.user, gone.p.name, 'vercel', val(`${gone.p.name}.podu.dev`));
    expect(rg.ok).toBe(true);
    await Promise.all([
      addSharedTxt(deps, a.user, a.p.name, 'vercel', val(`${a.p.name}.podu.dev`)),
      runSync(deps, { drift: true }),
      deletePod(deps, gone.user, gone.p.name),
    ]);
    expect(deps.dns.sharedValues('_vercel')).toEqual([val(`${a.p.name}.podu.dev`)]);
    expect((await db.select({ v: sharedTxt.value }).from(sharedTxt)).map((r) => r.v)).toEqual([val(`${a.p.name}.podu.dev`)]);
  });
});

describe('pod path never touches shared values (Spaceship)', () => {
  const cfg: SpaceshipConfig = { apiKey: 'k', apiSecret: 's', domain: 'podu.dev', baseUrl: 'https://spaceship.example/api/v1', dryRun: false };

  it('updating the pod (applyPod) leaves its journaled _vercel value alone', async () => {
    const server = spaceshipServer();
    const clock = () => NOW;
    const sd = { ...deps, dns: new SpaceshipDnsProvider(cfg, new DbJournal(db, { clock }), server.impl, { clock }) };
    const a = await owner();
    await sd.dns.applyPod(a.p.id, a.p.name, [{ relativeName: a.p.name, type: 'CNAME', values: ['cname.vercel-dns.com'] }]);
    const r = await addSharedTxt(sd, a.user, a.p.name, 'vercel', val(`${a.p.name}.podu.dev`));
    expect(r).toMatchObject({ ok: true, status: 'active' });
    expect(await updatePod(sd, a.user, a.p.name, { host: 'netlify', target: 'x.netlify.app' })).toEqual({ ok: true, status: 'active' });
    expect(server.zone.filter((z) => z.name === '_vercel').map((z) => z.value)).toEqual([val(`${a.p.name}.podu.dev`)]);
    expect((await db.select().from(dnsRecords).where(eq(dnsRecords.name, '_vercel')))).toHaveLength(1);
  });

  it('a crash between the Spaceship PUT and the commit leaves a published value that Podu can still remove later', async () => {
    const server = spaceshipServer([TXT('_vercel', val('example.com'))]);
    const clock = () => NOW;
    const a = await owner();
    // Simulates the function being killed (or COMMIT failing) after applyShared returned: the transaction rolls back.
    const crashing = new Proxy(db, {
      get(target, prop, recv) {
        if (prop === 'transaction') {
          return async (fn: (tx: unknown) => Promise<unknown>) =>
            target.transaction(async (tx) => {
              const out = await fn(tx);
              if (server.calls.some((c) => c.method === 'PUT')) throw new Error('killed before commit');
              return out;
            });
        }
        return Reflect.get(target, prop, recv);
      },
    }) as Db;
    const sd = { ...deps, db: crashing, dns: new SpaceshipDnsProvider(cfg, new DbJournal(db, { clock }), server.impl, { clock }) };
    await expect(addSharedTxt(sd, a.user, a.p.name, 'vercel', val(`${a.p.name}.podu.dev`))).rejects.toThrow('killed before commit');
    // The PUT landed; the journal row that proves Podu wrote it was rolled back.
    expect(server.zone.map((z) => z.value)).toContain(val(`${a.p.name}.podu.dev`));

    // Later: the value expires and the cron reconciles with a healthy database.
    const later = NOW.getTime() + (SHARED_TXT_TTL_DAYS + 1) * DAY;
    const lclock = () => new Date(later);
    const ld = { ...deps, now: lclock, dns: new SpaceshipDnsProvider(cfg, new DbJournal(db, { clock: lclock }), server.impl, { clock: lclock }) };
    await runSync(ld, { drift: true });
    await runSync(ld, { drift: true });
    expect(await db.select().from(sharedTxt).where(eq(sharedTxt.podId, a.p.id))).toHaveLength(0);
    // Podu must not leave its own value in the shared set forever.
    expect(server.zone.map((z) => z.value)).not.toContain(val(`${a.p.name}.podu.dev`));
    expect(server.zone.map((z) => z.value)).toContain(val('example.com'));
  });
});

describe('pods table sanity', () => {
  it('a removed pod row cascades its shared rows', async () => {
    const a = await owner();
    await addSharedTxt(deps, a.user, a.p.name, 'vercel', val(`${a.p.name}.podu.dev`));
    await db.delete(pods).where(eq(pods.id, a.p.id));
    expect(await db.select().from(sharedTxt).where(eq(sharedTxt.podId, a.p.id))).toHaveLength(0);
  });
});

/** A row and its version bump, as an add commits them. */
async function addRow(podId: number, value: string) {
  await db.transaction(async (tx) => {
    await tx.insert(sharedTxt).values({ podId, label: '_vercel', value, createdAt: NOW, expiresAt: new Date(NOW.getTime() + 30 * DAY) });
    await bumpSharedVersion(tx, '_vercel');
  });
}

describe('control: the "no transaction open" probe can detect an open transaction', () => {
  it('a query from outside an open PGlite transaction is blocked while it is open', async () => {
    let probe = '';
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      const q = db.execute(sql`select 1`).then(() => 'ran');
      probe = await Promise.race([q, new Promise<string>((r) => setTimeout(() => r('blocked'), 1000))]);
    });
    expect(probe).toBe('blocked');
  });
});

describe('a writer whose lease expires during its DNS round', () => {
  it('Azure: a slow writer must not overwrite the newer set of the writer that took the expired lease', async () => {
    const cfg: AzureConfig = { tenantId: 't', clientId: 'c', clientSecret: 'S', subscriptionId: 's', resourceGroup: 'rg', zone: 'podu.dev', dryRun: false };
    let t = NOW.getTime();
    const now = () => new Date(t);
    const a = await owner();
    const b = await owner();
    await addRow(a.p.id, val(`${a.p.name}.podu.dev`));
    let set: { etag: string; values: string[] } | null = null;
    let n = 0;
    let slowWriterPuts = 0;
    let other: unknown;
    const d = { ...deps, now } as typeof deps;
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://login.microsoftonline.com/')) return Response.json({ access_token: 'tok', expires_in: 3599 });
      const method = init?.method ?? 'GET';
      const h = (init?.headers ?? {}) as Record<string, string>;
      if (method === 'GET') return set ? Response.json({ etag: set.etag, properties: { metadata: { 'managed-by': 'podu-shared' }, TXTRecords: set.values.map((v) => ({ value: [v] })) } }) : new Response('{}', { status: 404 });
      if (slowWriterPuts++ === 0) {
        // The first writer's PUT is slow (4 rounds of GET+PUT at 8 s each can pass 60 s): its lease runs out, another
        // add commits and a second writer takes the lease and writes the newer set before this PUT reaches Azure.
        t += SHARED_LEASE_MS + 1000;
        await addRow(b.p.id, val(`${b.p.name}.podu.dev`));
        other = await syncSharedTxt(d, '_vercel');
      }
      const ok = h['If-Match'] ? set?.etag === h['If-Match'] : h['If-None-Match'] === '*' ? set === null : true;
      if (!ok) return new Response('{}', { status: 412 });
      const body = JSON.parse(String(init!.body)) as { properties: { TXTRecords: { value: string[] }[] } };
      set = { etag: `e${++n}`, values: body.properties.TXTRecords.map((r) => r.value.join('')) };
      return Response.json({}, { status: 200 });
    }) as typeof fetch;
    d.dns = new AzureDnsProvider(cfg, impl) as unknown as typeof deps.dns;
    await syncSharedTxt(d, '_vercel');
    expect(other).toBe('ok'); // the second writer told its user the value is live
    // ...so the value must still be in DNS after the slow writer finishes.
    expect(set!.values).toContain(val(`${b.p.name}.podu.dev`));
  });

  it('Spaceship: a slow writer must not delete a value the writer that took the expired lease just added', async () => {
    const cfg: SpaceshipConfig = { apiKey: 'k', apiSecret: 's', domain: 'podu.dev', baseUrl: 'https://spaceship.example/api/v1', dryRun: false };
    let t = NOW.getTime();
    const now = () => new Date(t);
    const a = await owner();
    const b = await owner();
    await addRow(a.p.id, val(`${a.p.name}.podu.dev`));
    const server = spaceshipServer([]);
    let first = true;
    let other: unknown;
    const d = { ...deps, now } as typeof deps;
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET' && first) {
        // The first writer's zone listing is slow (several pages at 8 s each): its lease runs out meanwhile.
        first = false;
        t += SHARED_LEASE_MS + 1000;
        await addRow(b.p.id, val(`${b.p.name}.podu.dev`));
        other = await syncSharedTxt(d, '_vercel');
      }
      return server.impl(input, init);
    }) as typeof fetch;
    d.dns = new SpaceshipDnsProvider(cfg, new DbJournal(db, { clock: now }), impl, { clock: now }) as unknown as typeof deps.dns;
    await syncSharedTxt(d, '_vercel');
    expect(other).toBe('ok');
    expect(server.zone.map((z) => z.value)).toContain(val(`${b.p.name}.podu.dev`));
  });
});

describe('Spaceship fence and journal ownership', () => {
  it('a fenced-out writer never drops the journal row of a value still in the zone (moved value plus a new put)', async () => {
    const cfg: SpaceshipConfig = { apiKey: 'k', apiSecret: 's', domain: 'podu.dev', baseUrl: 'https://spaceship.example/api/v1', dryRun: false };
    const V1 = val('one.podu.dev');
    const V2 = val('two.podu.dev');
    const server = spaceshipServer([TXT('_vercel', V1)]);
    const journal = new MemoryJournal();
    journal.rows.push({ podId: 9, type: 'TXT', name: '_vercel', value: V1, writtenAt: new Date(0) });
    const p = new SpaceshipDnsProvider(cfg, journal, server.impl);
    // The lease ran out while listing: the writer must change nothing.
    await expect(p.applyShared('_vercel', [{ value: V1, podId: 1 }, { value: V2, podId: 2 }], () => false)).rejects.toMatchObject({ retryable: true });
    expect(server.zone.map((z) => z.value)).toEqual([V1]);
    // V1 is in the zone and was Podu's: it must stay journaled (to its old or new pod), or Podu can never remove it.
    expect(journal.rows.map((r) => r.value)).toContain(V1);
  });
});
