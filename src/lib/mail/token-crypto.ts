import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM sealing for the mail tokens and the sign-in flow cookie. The key is MAIL_TOKEN_KEY: 32 random bytes in
 * base64 (`openssl rand -base64 32`). A sealed value is `v1.<kid>.<iv>.<ciphertext+tag>` (base64url parts), where kid
 * is the first 8 hex characters of SHA-256(key), so a changed key shows up as `key_changed` rather than a bad tag.
 * The purpose string is the GCM additional data: a value sealed for one field never opens as another.
 * Rotation = a new key and connecting again. Nothing here ever logs a key, a value or a ciphertext.
 */

export type MailKey = { key: Buffer; kid: string };
export type KeyLoad = { ok: true; key: MailKey } | { ok: false; reason: 'missing' | 'invalid' };
export type Purpose = 'mail:refresh' | 'mail:access' | 'mail:oauth-cookie';
export type Opened = { ok: true; value: string } | { ok: false; reason: 'format' | 'key_changed' | 'tampered' };

const B64_32 = /^[A-Za-z0-9+/]{43}=?$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The key from MAIL_TOKEN_KEY (pass the raw value). Anything but exactly 32 bytes of base64 is `invalid`. */
export function loadMailKey(raw: string | undefined): KeyLoad {
  const t = (raw ?? '').trim();
  if (!t) return { ok: false, reason: 'missing' };
  if (!B64_32.test(t)) return { ok: false, reason: 'invalid' };
  const key = Buffer.from(t, 'base64');
  if (key.length !== 32) return { ok: false, reason: 'invalid' };
  return { ok: true, key: { key, kid: createHash('sha256').update(key).digest('hex').slice(0, 8) } };
}

/** Seals `plaintext` with a random 12-byte IV. */
export function seal(k: MailKey, purpose: Purpose, plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv('aes-256-gcm', k.key, iv);
  c.setAAD(Buffer.from(purpose, 'utf8'));
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final(), c.getAuthTag()]);
  return `v1.${k.kid}.${iv.toString('base64url')}.${ct.toString('base64url')}`;
}

/** Opens a sealed value; a wrong format, another key or a failed tag is a typed failure, never an exception. */
export function openSealed(k: MailKey, purpose: Purpose, sealed: string): Opened {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1' || !/^[0-9a-f]{8}$/.test(parts[1]) || !B64URL.test(parts[2]) || !B64URL.test(parts[3])) {
    return { ok: false, reason: 'format' };
  }
  const iv = Buffer.from(parts[2], 'base64url');
  const ct = Buffer.from(parts[3], 'base64url');
  if (iv.length !== IV_BYTES || ct.length < TAG_BYTES) return { ok: false, reason: 'format' };
  if (parts[1] !== k.kid) return { ok: false, reason: 'key_changed' };
  try {
    const d = createDecipheriv('aes-256-gcm', k.key, iv);
    d.setAAD(Buffer.from(purpose, 'utf8'));
    d.setAuthTag(ct.subarray(ct.length - TAG_BYTES));
    const value = Buffer.concat([d.update(ct.subarray(0, ct.length - TAG_BYTES)), d.final()]).toString('utf8');
    return { ok: true, value };
  } catch {
    return { ok: false, reason: 'tampered' };
  }
}
