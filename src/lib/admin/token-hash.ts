/**
 * A sha-256 hex digest: the form admin_sessions.token_hash has (src/lib/admin/session.ts). No imports, so the mail
 * sign-in's flow cookie can check the shape too.
 */
const HASH_RE = /^[0-9a-f]{64}$/;

export const isTokenHash = (v: unknown): v is string => typeof v === 'string' && HASH_RE.test(v);
