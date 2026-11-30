import { and, eq, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, mailConnection } from '@/db/schema';
import { adminAudit } from '@/lib/admin/common';
import type { SessionUser } from '@/lib/pods/service';
import { authOrigin, mailConfigFromEnv } from './config';
import { loadMailKey, openSealed } from './token-crypto';

export type MailRow = typeof mailConnection.$inferSelect;
export type SealedTokens = { refreshEnc: string; accessEnc: string; accessExpiresAt: Date; grantedScopes?: string | null };

const ROW = eq(mailConnection.id, 1);

export async function readConnection(db: Db): Promise<MailRow | null> {
  const [row] = await db.select().from(mailConnection).where(ROW);
  return row ?? null;
}

export const isSameMailbox = (row: Pick<MailRow, 'mailbox'>, mailbox: string): boolean => row.mailbox.trim().toLowerCase() === mailbox.trim().toLowerCase();

export type RowStamp = { connectedAtMs: number; updatedAtMs: number };
export const rowStamp = (row: MailRow | null): RowStamp => ({ connectedAtMs: row?.connectedAt?.getTime() ?? 0, updatedAtMs: row?.updatedAt.getTime() ?? 0 });

export function isReplay(row: MailRow | null, stamp: RowStamp): boolean {
  const now = rowStamp(row);
  return now.connectedAtMs !== stamp.connectedAtMs || now.updatedAtMs !== stamp.updatedAtMs;
}

function matchesStamp(stamp: RowStamp): SQL {
  const ms = (col: typeof mailConnection.connectedAt | typeof mailConnection.updatedAt, v: number) =>
    sql`date_trunc('milliseconds', ${col}) = ${new Date(v).toISOString()}::timestamptz`;
  return and(ROW, stamp.connectedAtMs === 0 ? isNull(mailConnection.connectedAt) : ms(mailConnection.connectedAt, stamp.connectedAtMs), ms(mailConnection.updatedAt, stamp.updatedAtMs))!;
}

export async function saveConnection(db: Db, admin: SessionUser, mailbox: string, t: SealedTokens, at: Date, stamp: RowStamp): Promise<boolean> {
  const values = {
    mailbox,
    status: 'connected' as const,
    refreshTokenEnc: t.refreshEnc,
    accessTokenEnc: t.accessEnc,
    accessExpiresAt: t.accessExpiresAt,
    grantedScopes: t.grantedScopes ?? null,
    connectedAt: at,
    connectedBy: admin.id,
    lastOkAt: null,
    lastErrorAt: null,
    lastErrorCode: null,
    updatedAt: at,
  };
  return db.transaction(async (tx) => {
    const rows =
      stamp.connectedAtMs === 0 && stamp.updatedAtMs === 0
        ? await tx.insert(mailConnection).values({ id: 1, ...values, version: 1 }).onConflictDoNothing({ target: mailConnection.id }).returning({ id: mailConnection.id })
        : await tx.update(mailConnection).set({ ...values, version: sql`${mailConnection.version} + 1` }).where(matchesStamp(stamp)).returning({ id: mailConnection.id });
    if (rows.length !== 1) return false;
    await adminAudit(tx, at, admin, 'mail_connect', null, null, { mailbox });
    return true;
  });
}

export async function auditRefusedConnect(db: Db, admin: SessionUser, mailbox: string, at: Date): Promise<void> {
  await adminAudit(db, at, admin, 'mail_connect_refused', null, null, { expected: mailbox, reason: 'wrong_mailbox' });
}

export async function casTokens(db: Db, version: number, t: SealedTokens): Promise<boolean> {
  const rows = await db
    .update(mailConnection)
    .set({
      refreshTokenEnc: t.refreshEnc,
      accessTokenEnc: t.accessEnc,
      accessExpiresAt: t.accessExpiresAt,
      ...(t.grantedScopes ? { grantedScopes: t.grantedScopes } : {}),
      version: version + 1,
    })
    .where(and(ROW, eq(mailConnection.version, version), eq(mailConnection.status, 'connected')))
    .returning({ id: mailConnection.id });
  return rows.length === 1;
}

export async function markNeedsReconnect(db: Db, version: number, code: string, at: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(mailConnection)
      .set({ status: 'needs_reconnect', refreshTokenEnc: null, accessTokenEnc: null, accessExpiresAt: null, lastErrorAt: at, lastErrorCode: code, version: version + 1 })
      .where(and(ROW, eq(mailConnection.version, version), eq(mailConnection.status, 'connected')))
      .returning({ mailbox: mailConnection.mailbox });
    if (rows.length !== 1) return false;
    await tx.insert(auditLog).values({ userId: null, actor: 'system', action: 'mail_needs_reconnect', podName: null, before: null, after: { mailbox: rows[0].mailbox, code }, createdAt: at });
    return true;
  });
}

export async function disconnectMailbox(db: Db, admin: SessionUser, at: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(mailConnection)
      .set({ status: 'disconnected', refreshTokenEnc: null, accessTokenEnc: null, accessExpiresAt: null, grantedScopes: null, connectedBy: null, lastOkAt: null, lastErrorAt: null, lastErrorCode: null, version: sql`${mailConnection.version} + 1`, updatedAt: at })
      .where(and(ROW, ne(mailConnection.status, 'disconnected')))
      .returning({ mailbox: mailConnection.mailbox });
    if (rows.length !== 1) return false;
    await adminAudit(tx, at, admin, 'mail_disconnect', null, null, { mailbox: rows[0].mailbox });
    return true;
  });
}

export async function recordOk(db: Db, at: Date, generation: Date): Promise<void> {
  await db.update(mailConnection).set({ lastOkAt: at }).where(and(ROW, eq(mailConnection.connectedAt, generation), eq(mailConnection.status, 'connected')));
}

export async function recordError(db: Db, code: string, at: Date, generation: Date): Promise<void> {
  await db
    .update(mailConnection)
    .set({ lastErrorAt: at, lastErrorCode: code })
    .where(and(ROW, eq(mailConnection.connectedAt, generation), eq(mailConnection.status, 'connected')));
}

export type MailState = 'off_config' | 'off_key' | 'not_connected' | 'connected' | 'needs_reconnect';
export type MailProblem = 'key_changed' | 'token_unreadable' | 'mailbox_differs';
export type MailStatus = {
  state: MailState;
  problem: MailProblem | null;
  mailbox: string | null;
  expectedMailbox: string | null;
  connectedAt: string | null;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastErrorCode: string | null;
  sendAsDenied: boolean;
  failing: boolean;
  linked: boolean;
  authUrlMissing: boolean;
};

export const isSendAsCode = (code: string | null | undefined): boolean => !!code && /SendAs|SendOnBehalf/i.test(code);

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export async function getMailStatus(db: Db, env: Record<string, string | undefined> = process.env): Promise<MailStatus> {
  const config = mailConfigFromEnv(env);
  const key = loadMailKey(env.MAIL_TOKEN_KEY);
  const row = await readConnection(db);
  const errorIsLatest = !!row?.lastErrorAt && (!row.lastOkAt || row.lastErrorAt.getTime() > row.lastOkAt.getTime());
  const base = {
    problem: null,
    mailbox: row?.mailbox ?? null,
    expectedMailbox: config?.mailbox ?? null,
    connectedAt: iso(row?.connectedAt ?? null),
    lastOkAt: iso(row?.lastOkAt ?? null),
    lastErrorAt: iso(row?.lastErrorAt ?? null),
    lastErrorCode: row?.lastErrorCode ?? null,
    sendAsDenied: errorIsLatest && isSendAsCode(row?.lastErrorCode),
    failing: false,
    linked: !!row && row.status !== 'disconnected',
    authUrlMissing: authOrigin(env) === null,
  };
  if (!config) return { state: 'off_config', ...base };
  if (!key.ok) return { state: 'off_key', ...base };
  if (!row || row.status === 'disconnected') return { state: 'not_connected', ...base };
  if (!isSameMailbox(row, config.mailbox)) return { state: 'not_connected', ...base, problem: 'mailbox_differs' };
  if (row.status === 'needs_reconnect') return { state: 'needs_reconnect', ...base };
  const opened = row.refreshTokenEnc ? openSealed(key.key, 'mail:refresh', row.refreshTokenEnc) : null;
  if (opened?.ok) return { state: 'connected', ...base, failing: errorIsLatest };
  return { state: 'needs_reconnect', ...base, problem: opened?.ok === false && opened.reason === 'key_changed' ? 'key_changed' : 'token_unreadable' };
}
