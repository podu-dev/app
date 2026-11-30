import { createHmac } from 'node:crypto';

export function signBody(secret: string, ts: number, body: string): string {
  return createHmac('sha256', Buffer.from(secret, 'utf8')).update(Buffer.from(`${ts}.${body}`, 'utf8')).digest('hex');
}
