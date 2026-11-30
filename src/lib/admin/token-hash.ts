const HASH_RE = /^[0-9a-f]{64}$/;

export const isTokenHash = (v: unknown): v is string => typeof v === 'string' && HASH_RE.test(v);
