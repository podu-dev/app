import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt, or, sql } from 'drizzle-orm';
import { adminSessions, admins, auditLog } from '@/db/schema';
import { PROVIDER_LABELS, type ProviderId } from '@/lib/auth/provider-ids';
import { notifyUser } from '@/lib/mail/notify';
import { adminSignIn } from '@/lib/mail/templates';
import type { Deps, SignedInUser } from '@/lib/pods/service';
import { clockOf } from './common';
import { isTokenHash } from './token-hash';

export const ADMIN_SESSION_MS = 12 * 60 * 60_000;
export const ADMIN_IDLE_MS = 2 * 60 * 60_000;
const BUMP_MS = 60_000;
export const ADMIN_ALERT_TO = 'hello@podu.dev';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const hashToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');
const newToken = (): string => randomBytes(32).toString('base64url');
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

export type AdminSignIn = { userId: number; provider: ProviderId; providerAccountId: string; login: string; twoFactor?: boolean };
export type CreateResult = { ok: true; token: string } | { ok: false; reason: 'not-admin' | 'two-factor-off' };

type SessionDeps = Pick<Deps, 'db' | 'mailer' | 'now'>;

export async function createAdminSession(deps: SessionDeps, a: AdminSignIn): Promise<CreateResult> {
  const now = clockOf(deps);
  const [admin] = await deps.db
    .select({ userId: admins.userId })
    .from(admins)
    .where(and(eq(admins.provider, a.provider), eq(admins.providerAccountId, a.providerAccountId), eq(admins.userId, a.userId)));
  if (!admin) return { ok: false, reason: 'not-admin' };
  if (a.twoFactor === false) {
    await deps.db.delete(adminSessions).where(sessionsOf(a));
    return { ok: false, reason: 'two-factor-off' };
  }

  const token = newToken();
  const twoFactor = a.twoFactor === true ? 'on' : 'not_reported';
  await deps.db.transaction(async (tx) => {
    await tx.delete(adminSessions).where(sessionsOf(a));
    await tx.insert(adminSessions).values({
      tokenHash: hashToken(token),
      provider: a.provider,
      providerAccountId: a.providerAccountId,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + ADMIN_SESSION_MS),
    });
    await tx.insert(auditLog).values({ userId: a.userId, actor: '@' + a.login, action: 'admin_sign_in', podName: null, before: null, after: { provider: a.provider, twoFactor }, createdAt: now });
  });
  await notifyUser(deps, ADMIN_ALERT_TO, adminSignIn(PROVIDER_LABELS[a.provider], a.login, now, twoFactor === 'not_reported'));
  return { ok: true, token };
}

const sessionsOf = (a: Pick<AdminSignIn, 'provider' | 'providerAccountId'>) => and(eq(adminSessions.provider, a.provider), eq(adminSessions.providerAccountId, a.providerAccountId));

const stale = (now: Date) => or(lt(adminSessions.expiresAt, ts(now)), lt(adminSessions.lastSeenAt, ts(new Date(now.getTime() - ADMIN_IDLE_MS))));

export async function validateAdminSession(deps: Pick<Deps, 'db' | 'now'>, user: SignedInUser | null | undefined, cookie: string | null | undefined): Promise<boolean> {
  if (typeof cookie !== 'string' || !TOKEN_RE.test(cookie)) return false;
  return validateAdminSessionHash(deps, user, hashToken(cookie));
}

export async function validateAdminSessionHash(deps: Pick<Deps, 'db' | 'now'>, user: SignedInUser | null | undefined, hash: string | null | undefined): Promise<boolean> {
  if (!user || !isTokenHash(hash)) return false;
  const now = clockOf(deps);
  const [row] = await deps.db
    .select({ due: sql<boolean>`${adminSessions.lastSeenAt} < ${ts(new Date(now.getTime() - BUMP_MS))}` })
    .from(adminSessions)
    .innerJoin(admins, and(eq(admins.provider, adminSessions.provider), eq(admins.providerAccountId, adminSessions.providerAccountId)))
    .where(
      and(
        eq(adminSessions.tokenHash, hash),
        eq(adminSessions.provider, user.provider),
        eq(adminSessions.providerAccountId, user.providerAccountId),
        eq(admins.userId, user.id),
        gt(adminSessions.expiresAt, ts(now)),
        gt(adminSessions.lastSeenAt, ts(new Date(now.getTime() - ADMIN_IDLE_MS))),
      ),
    );
  if (!row) return false;
  if (row.due) await deps.db.update(adminSessions).set({ lastSeenAt: now }).where(eq(adminSessions.tokenHash, hash));
  return true;
}

export async function endAdminSession(deps: Pick<Deps, 'db'>, cookie: string | null | undefined): Promise<void> {
  if (typeof cookie !== 'string' || !TOKEN_RE.test(cookie)) return;
  await deps.db.delete(adminSessions).where(eq(adminSessions.tokenHash, hashToken(cookie)));
}

export const staleAdminSessions = stale;
