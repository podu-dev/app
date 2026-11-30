import type { MailContent } from './templates';
import type { Mailer } from './types';

type WithMailer = { mailer?: Mailer };

async function sendSafely(mailer: Mailer, to: string, content: MailContent, replyTo?: string): Promise<void> {
  try {
    await mailer.send({ to, ...content, ...(replyTo ? { replyTo } : {}) });
  } catch (e) {
    console.error('Mail failed', e instanceof Error ? e.name : 'unknown error');
  }
}

export async function notifyAdmin(deps: WithMailer, content: MailContent): Promise<void> {
  const to = process.env.MAIL_ADMIN_TO?.trim();
  if (!to || !deps.mailer) return;
  await sendSafely(deps.mailer, to, content);
}

export async function notifyUser(deps: WithMailer, to: string | null | undefined, content: MailContent, replyTo?: string): Promise<void> {
  const addr = to?.trim();
  if (!addr || !deps.mailer) return;
  await sendSafely(deps.mailer, addr, content, replyTo);
}
