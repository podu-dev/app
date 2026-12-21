import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { runSync } from '@/lib/cron/sync';
import { DbJournal } from '@/lib/dns/journal';
import { SpaceshipDnsProvider, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { RecordingMailer } from '@/lib/mail/types';
import type { Deps } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { NOW } from './helpers';
import { spaceshipServer } from './spaceship-server';

// The drift plans against the provider's own configured domain, not the default zone name.
const planSync = vi.hoisted(() => vi.fn());
vi.mock('@/lib/dns/plan', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/dns/plan')>();
  planSync.mockImplementation(actual.planSync);
  return { ...actual, planSync };
});

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('runSync drift: zone name', () => {
  it('passes the Spaceship provider’s domain to planSync', async () => {
    const clock = () => NOW;
    const cfg: SpaceshipConfig = { apiKey: 'k', apiSecret: 's', domain: 'example.dev', baseUrl: 'https://spaceship.test/api/v1', dryRun: false };
    const server = spaceshipServer([]);
    const dns = new SpaceshipDnsProvider(cfg, new DbJournal(db, { clock }), server.impl, { clock });
    const deps = { db, dns, mailer: new RecordingMailer(), now: clock } as Deps;
    await runSync(deps, { drift: true });
    expect(planSync).toHaveBeenCalledTimes(1);
    expect(planSync.mock.calls[0][1]).toBe('example.dev');
  });
});
