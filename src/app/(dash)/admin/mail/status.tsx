import type { MailStatus } from '@/lib/mail/connection';

/**
 * The mail status, or null when it can't be read (for example before migration 0007 is applied). Logs the error class
 * only; an admin page never fails because of it. Overview shows a mail problem in its "Needs you" list
 * (mailProblem in src/lib/admin/overview.ts).
 */
export async function readMailStatus(read: () => Promise<MailStatus>): Promise<MailStatus | null> {
  try {
    return await read();
  } catch (e) {
    console.error('Mail status not readable', e instanceof Error ? e.name : 'unknown error');
    return null;
  }
}
