import type { Db } from '@/db/client';
import type { MailConfig } from './config';
import { casTokens, type MailRow } from './connection';
import { refreshTokens } from './oauth';
import { scopeForRefresh } from './scopes';
import { openSealed, seal, type MailKey } from './token-crypto';

export const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export function cachedAccessToken(key: MailKey, row: MailRow, now: Date): string | null {
  if (!row.accessTokenEnc || !row.accessExpiresAt || row.accessExpiresAt.getTime() - now.getTime() <= REFRESH_MARGIN_MS) return null;
  const opened = openSealed(key, 'mail:access', row.accessTokenEnc);
  return opened.ok ? opened.value : null;
}

export type RowRefresh =
  | { ok: true; token: string; version: number }
  | { ok: false; lost: true }
  | { ok: false; lost: false; unreadable: true; code: string }
  | { ok: false; lost: false; unreadable: false; reconnect: boolean; code: string };

export async function refreshRow(db: Db, config: MailConfig, key: MailKey, row: MailRow, fetchImpl: typeof fetch, at: Date): Promise<RowRefresh> {
  const rt = row.refreshTokenEnc ? openSealed(key, 'mail:refresh', row.refreshTokenEnc) : null;
  if (!rt || !rt.ok) return { ok: false, lost: false, unreadable: true, code: rt?.ok === false && rt.reason === 'key_changed' ? 'token_key_changed' : 'token_unreadable' };
  const r = await refreshTokens(config, rt.value, scopeForRefresh(row.grantedScopes), fetchImpl);
  if (!r.ok) return { ok: false, lost: false, unreadable: false, reconnect: r.reconnect, code: r.code };
  const won = await casTokens(db, row.version, {
    refreshEnc: seal(key, 'mail:refresh', r.refreshToken ?? rt.value),
    accessEnc: seal(key, 'mail:access', r.accessToken),
    accessExpiresAt: new Date(at.getTime() + r.expiresIn * 1000),
    grantedScopes: r.scope,
  });
  return won ? { ok: true, token: r.accessToken, version: row.version + 1 } : { ok: false, lost: true };
}
