import type { MailContent } from './templates';
import type { Mailer } from './types';

type WithMailer = { mailer?: Mailer };

// Never fails the caller: a throwing mailer is logged with its error class only (never the address or the text).
async function sendSafely(mailer: Mailer, to: string, content: MailContent, replyTo?: string): Promise<void> {
  try {
    await mailer.send({ to, ...content, ...(replyTo ? { replyTo } : {}) });
  } catch (e) {
    console.error('Mail failed', e instanceof Error ? e.name : 'unknown error');
  }
}

/**
 * Mails the admin address (MAIL_ADMIN_TO) when it and a mailer are set. Never fails the caller's request: a throwing
 * mailer is logged with its error class only. Awaited so a serverless function doesn't end before the send.
 */
export async function notifyAdmin(deps: WithMailer, content: MailContent): Promise<void> {
  const to = process.env.MAIL_ADMIN_TO?.trim();
  if (!to || !deps.mailer) return;
  await sendSafely(deps.mailer, to, content);
}

/** Mails a user when they have an address and a mailer is set. Same no-throw rule as notifyAdmin. */
export async function notifyUser(deps: WithMailer, to: string | null | undefined, content: MailContent, replyTo?: string): Promise<void> {
  const addr = to?.trim();
  if (!addr || !deps.mailer) return;
  await sendSafely(deps.mailer, addr, content, replyTo);
}
