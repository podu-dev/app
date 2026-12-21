import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { pods } from '@/db/schema';
import { runSync } from '@/lib/cron/sync';
import { DbJournal } from '@/lib/dns/journal';
import { SpaceshipDnsProvider, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { RecordingMailer } from '@/lib/mail/types';
import type { Deps } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { mkPod, mkUser, NOW, podById } from './helpers';
import { spaceshipServer } from './spaceship-server';

const cfg: SpaceshipConfig = { apiKey: 'k', apiSecret: 's', domain: 'podu.dev', baseUrl: 'https://spaceship.test/api/v1', dryRun: false };
const clock = () => NOW;

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('cron regressions', () => {
  it('drift re-apply: a pod suspended during the re-apply does not keep its fresh DNS', async () => {
    const server = spaceshipServer([]);
    const dns = new SpaceshipDnsProvider(cfg, new DbJournal(db, { clock }), server.impl, { clock });
    const deps = { db, dns, mailer: new RecordingMailer(), now: clock } as Deps;
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'active', records: { '@': { CNAME: 'site.vercel.app' } } });
    const orig = dns.applyPod.bind(dns);
    vi.spyOn(dns, 'applyPod').mockImplementation(async (id, name, sets) => {
      await orig(id, name, sets);
      // A takedown lands while the PUT is in flight (its DNS delete ran before the PUT).
      await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, id));
    });
    await runSync(deps, { drift: true });
    expect((await podById(db, p.id)).status).toBe('suspended');
    expect(server.zone.filter((z) => z.name === p.name)).toEqual([]);
  });
});
