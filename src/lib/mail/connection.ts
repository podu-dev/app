import { and, eq, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, mailConnection } from '@/db/schema';
import { adminAudit } from '@/lib/admin/common';
import type { SessionUser } from '@/lib/pods/service';
import { authOrigin, mailConfigFromEnv } from './config';
import { loadMailKey, openSealed } from './token-crypto';

/**
 * The mail_connection row (one row, id = 1): read, connect, token compare-and-swap on `version`, the needs-reconnect
 * transition, disconnect, and the send results. No token ever goes into an audit row or a log.
 */

export type MailRow = typeof mailConnection.$inferSelect;
/** `grantedScopes`: the sanitised `scope` of the token response; null or absent keeps what the row has on a refresh. */
export type SealedTokens = { refreshEnc: string; accessEnc: string; accessExpiresAt: Date; grantedScopes?: string | null };

const ROW = eq(mailConnection.id, 1);

export async function readConnection(db: Db): Promise<MailRow | null> {
  const [row] = await db.select().from(mailConnection).where(ROW);
  return row ?? null;
}

/** The stored row belongs to this mailbox (case-insensitive): a row for another GRAPH_MAILBOX counts as not connected. */
export const isSameMailbox = (row: Pick<MailRow, 'mailbox'>, mailbox: string): boolean => row.mailbox.trim().toLowerCase() === mailbox.trim().toLowerCase();

/** The row's connect/disconnect marks in ms (0 without a row), kept in the sealed flow cookie at Connect Outlook. */
export type RowStamp = { connectedAtMs: number; updatedAtMs: number };
export const rowStamp = (row: MailRow | null): RowStamp => ({ connectedAtMs: row?.connectedAt?.getTime() ?? 0, updatedAtMs: row?.updatedAt.getTime() ?? 0 });

/**
 * True when the row is no longer the one the sign-in started from: its connected_at or updated_at differs from the
 * stamp taken at Connect Outlook (a connect or a disconnect happened since, so the callback is a replay or stale).
 * An equality check on values read from the same row, never a clock comparison between instances. updated_at is only
 * written by connect and disconnect, so a token refresh or a needs-reconnect change never refuses a sign-in.
 */
export function isReplay(row: MailRow | null, stamp: RowStamp): boolean {
  const now = rowStamp(row);
  return now.connectedAtMs !== stamp.connectedAtMs || now.updatedAtMs !== stamp.updatedAtMs;
}

/** The row still matches the stamp: compared at ms precision (the stamp is in ms), never across clocks. */
function matchesStamp(stamp: RowStamp): SQL {
  const ms = (col: typeof mailConnection.connectedAt | typeof mailConnection.updatedAt, v: number) =>
    sql`date_trunc('milliseconds', ${col}) = ${new Date(v).toISOString()}::timestamptz`;
  return and(ROW, stamp.connectedAtMs === 0 ? isNull(mailConnection.connectedAt) : ms(mailConnection.connectedAt, stamp.connectedAtMs), ms(mailConnection.updatedAt, stamp.updatedAtMs))!;
}

/**
 * A successful sign-in: the row becomes connected with the new sealed tokens and clean send facts; audit
 * `mail_connect` in the same transaction. Saved only if the row is still the one the sign-in started from (`stamp`):
 * no row then → insert, unless another sign-in inserted first; a row then → update only while its connected_at and
 * updated_at are unchanged (a Disconnect or another connect during the token exchange wins). False = not saved.
 */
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

/** A sign-in as another account: nothing is stored; audit `mail_connect_refused` (the expected mailbox only). */
export async function auditRefusedConnect(db: Db, admin: SessionUser, mailbox: string, at: Date): Promise<void> {
  await adminAudit(db, at, admin, 'mail_connect_refused', null, null, { expected: mailbox, reason: 'wrong_mailbox' });
}

/**
 * Stores refreshed tokens only if nobody changed the row since it was read at `version`. False = lost the race. A
 * refresh that came back with scopes records them in the same write (Microsoft's word on what the token carries).
 */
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

/**
 * connected → needs_reconnect (the grant is gone): tokens dropped, the error recorded, and one system audit row
 * `mail_needs_reconnect`, only by the writer that made the transition. False when the row moved on meanwhile.
 */
export async function markNeedsReconnect(db: Db, version: number, code: string, at: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(mailConnection)
      // updated_at stays: it marks connect and disconnect only (isReplay).
      .set({ status: 'needs_reconnect', refreshTokenEnc: null, accessTokenEnc: null, accessExpiresAt: null, lastErrorAt: at, lastErrorCode: code, version: version + 1 })
      .where(and(ROW, eq(mailConnection.version, version), eq(mailConnection.status, 'connected')))
      .returning({ mailbox: mailConnection.mailbox });
    if (rows.length !== 1) return false;
    await tx.insert(auditLog).values({ userId: null, actor: 'system', action: 'mail_needs_reconnect', podName: null, before: null, after: { mailbox: rows[0].mailbox, code }, createdAt: at });
    return true;
  });
}

/** Admin › Email › Disconnect: tokens dropped, status disconnected; audit `mail_disconnect`. False when nothing was connected. */
export async function disconnectMailbox(db: Db, admin: SessionUser, at: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(mailConnection)
      // connected_at stays: with updated_at it is the callback's replay check. The send facts and who connected
      // (data minimisation) go with the connection.
      .set({ status: 'disconnected', refreshTokenEnc: null, accessTokenEnc: null, accessExpiresAt: null, grantedScopes: null, connectedBy: null, lastOkAt: null, lastErrorAt: null, lastErrorCode: null, version: sql`${mailConnection.version} + 1`, updatedAt: at })
      .where(and(ROW, ne(mailConnection.status, 'disconnected')))
      .returning({ mailbox: mailConnection.mailbox });
    if (rows.length !== 1) return false;
    await adminAudit(tx, at, admin, 'mail_disconnect', null, null, { mailbox: rows[0].mailbox });
    return true;
  });
}

/**
 * A send went out on the connection that began at `generation` (its connected_at). Not a token write, so `version`
 * stays, and a routine token refresh during the send doesn't drop the result; a reconnect (a new connected_at) or a
 * disconnect does, so an old send never writes onto a new connection.
 */
export async function recordOk(db: Db, at: Date, generation: Date): Promise<void> {
  await db.update(mailConnection).set({ lastOkAt: at }).where(and(ROW, eq(mailConnection.connectedAt, generation), eq(mailConnection.status, 'connected')));
}

/** A send or refresh on the connection of `generation` failed with this (already sanitised) code. Same rule as recordOk. */
export async function recordError(db: Db, code: string, at: Date, generation: Date): Promise<void> {
  await db
    .update(mailConnection)
    .set({ lastErrorAt: at, lastErrorCode: code })
    .where(and(ROW, eq(mailConnection.connectedAt, generation), eq(mailConnection.status, 'connected')));
}

export type MailState = 'off_config' | 'off_key' | 'not_connected' | 'connected' | 'needs_reconnect';
/**
 * Why the state is what it is, when there is more to say: key_changed / token_unreadable (needs_reconnect: the stored
 * token can't be opened with MAIL_TOKEN_KEY, or is damaged), mailbox_differs (not_connected: the row is for another
 * mailbox than GRAPH_MAILBOX).
 */
export type MailProblem = 'key_changed' | 'token_unreadable' | 'mailbox_differs';
export type MailStatus = {
  state: MailState;
  problem: MailProblem | null;
  /** The mailbox of the stored connection (a fact), or null without one. */
  mailbox: string | null;
  /** The mailbox to sign in as: GRAPH_MAILBOX. Every instruction uses this one. */
  expectedMailbox: string | null;
  connectedAt: string | null;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastErrorCode: string | null;
  /** The latest send result is Exchange refusing the From alias. */
  sendAsDenied: boolean;
  /** Connected, but the latest send result is a failure (for example an expired client secret, 403, 5xx, network). */
  failing: boolean;
  /** A connected or needs-reconnect row exists (it can be disconnected, which needs no key). */
  linked: boolean;
  /** AUTH_URL is not a valid dashboard origin: Connect Outlook can't start. */
  authUrlMissing: boolean;
};

export const isSendAsCode = (code: string | null | undefined): boolean => !!code && /SendAs|SendOnBehalf/i.test(code);

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** What Admin shows about mail: a database read only (never a Microsoft call). */
export async function getMailStatus(db: Db, env: Record<string, string | undefined> = process.env): Promise<MailStatus> {
  const config = mailConfigFromEnv(env);
  const key = loadMailKey(env.MAIL_TOKEN_KEY);
  const row = await readConnection(db);
  // The latest result is a failure: an error later than the last success (or no success at all).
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
