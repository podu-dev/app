import { createHmac } from 'node:crypto';

/**
 * Podu Desk intake signature: lower-case hex HMAC-SHA256 of the UTF-8 string
 * `timestamp + "." + rawBody`, keyed with PODU_DESK_INTAKE_SECRET. `body` must be the exact string that is sent.
 */
export function signBody(secret: string, ts: number, body: string): string {
  return createHmac('sha256', Buffer.from(secret, 'utf8')).update(Buffer.from(`${ts}.${body}`, 'utf8')).digest('hex');
}
