import type { Db } from '@/db/client';
import type { MailConfig } from './config';
import { casTokens, type MailRow } from './connection';
import { refreshTokens } from './oauth';
import { scopeForRefresh } from './scopes';
import { openSealed, seal, type MailKey } from './token-crypto';

/**
 * The connection's Graph access token, shared by mail and the OneDrive backup: the sealed cached one while it has more
 * than REFRESH_MARGIN_MS left, else one refresh stored with the compare-and-swap on `version`. These helpers never
 * write anything else on the row and never log: what a failure means (a reconnect, a recorded error, nothing at all) is
 * the caller's decision.
 */

export const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** The cached access token, or null when missing, unreadable or within REFRESH_MARGIN_MS of expiry. */
export function cachedAccessToken(key: MailKey, row: MailRow, now: Date): string | null {
  if (!row.accessTokenEnc || !row.accessExpiresAt || row.accessExpiresAt.getTime() - now.getTime() <= REFRESH_MARGIN_MS) return null;
  const opened = openSealed(key, 'mail:access', row.accessTokenEnc);
  return opened.ok ? opened.value : null;
}

export type RowRefresh =
  /** Stored: the row is now at `version`. */
  | { ok: true; token: string; version: number }
  /** The row changed meanwhile (another refresh, a reconnect or a disconnect): read it again. */
  | { ok: false; lost: true }
  /** The stored refresh token can't be opened with this key (`token_key_changed`) or is damaged (`token_unreadable`). */
  | { ok: false; lost: false; unreadable: true; code: string }
  /** Microsoft refused or failed; `reconnect` = the grant is gone. */
  | { ok: false; lost: false; unreadable: false; reconnect: boolean; code: string };

/**
 * One refresh of `row`, asking only for the scopes it was granted. On success the rotated refresh token (or the old one
 * if none came back), the new access token and any returned scopes are stored only if the row is still at its version.
 */
export async function refreshRow(db: Db, config: MailConfig, key: MailKey, row: MailRow, fetchImpl: typeof fetch, at: Date): Promise<RowRefresh> {
  const rt = row.refreshTokenEnc ? openSealed(key, 'mail:refresh', row.refreshTokenEnc) : null;
  if (!rt || !rt.ok) return { ok: false, lost: false, unreadable: true, code: rt?.ok === false && rt.reason === 'key_changed' ? 'token_key_changed' : 'token_unreadable' };
  const r = await refreshTokens(config, rt.value, scopeForRefresh(row.grantedScopes), fetchImpl);
  if (!r.ok) return { ok: false, lost: false, unreadable: false, reconnect: r.reconnect, code: r.code };
  const won = await casTokens(db, row.version, {
    // Microsoft rotates refresh tokens: keep the new one, or the old one if none came back.
    refreshEnc: seal(key, 'mail:refresh', r.refreshToken ?? rt.value),
    accessEnc: seal(key, 'mail:access', r.accessToken),
    accessExpiresAt: new Date(at.getTime() + r.expiresIn * 1000),
    grantedScopes: r.scope,
  });
  return won ? { ok: true, token: r.accessToken, version: row.version + 1 } : { ok: false, lost: true };
}
