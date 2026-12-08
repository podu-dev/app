import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import type { AiCheck } from '@/db/schema';
import { listPodsPage, podQuery } from '@/lib/admin/pod-list';
import { aiFlagged } from '@/lib/security/ai-flag';
import { createTestDb } from '../helpers/db';
import { NOW, mkPod, mkUser } from './helpers';

vi.mock('@/auth', () => ({ auth: async () => null }));

const at = NOW.toISOString();
const check = (verdict: AiCheck['verdict'], flaggedAt?: string): AiCheck => ({ at, verdict, reason: 'r', url: 'https://x.podu.dev/', ...(flaggedAt ? { flaggedAt } : {}) });

describe('"AI flagged" in Admin › Pods', () => {
  it('flagged while the verdict is phishing or suspicious, or a flag is on record under a later unreadable result', () => {
    expect(aiFlagged(null)).toBe(false);
    expect(aiFlagged(check('clean'))).toBe(false);
    expect(aiFlagged(check('unreadable'))).toBe(false);
    expect(aiFlagged(check('phishing'))).toBe(true);
    expect(aiFlagged(check('suspicious'))).toBe(true);
    expect(aiFlagged(check('unreadable', at))).toBe(true);
  });

  let db: Db;
  beforeAll(async () => {
    db = await createTestDb();
  });

  it('listPodsPage marks a pod whose unreadable result still carries a flag', async () => {
    const u = await mkUser(db, { login: 'ai-owner' });
    await mkPod(db, u.id, { name: 'ai-unread-flag', aiCheck: check('unreadable', at) });
    await mkPod(db, u.id, { name: 'ai-unread', aiCheck: check('unreadable') });
    await mkPod(db, u.id, { name: 'ai-phish', aiCheck: check('phishing', at) });
    await mkPod(db, u.id, { name: 'ai-clean', aiCheck: check('clean') });
    const r = await listPodsPage({ db }, podQuery({ q: 'ai-' }), NOW);
    expect(Object.fromEntries(r.rows.map((x) => [x.name, x.aiFlagged]))).toEqual({ 'ai-unread-flag': true, 'ai-unread': false, 'ai-phish': true, 'ai-clean': false });
  });
});
