import type { MailStatus } from '@/lib/mail/connection';

export async function readMailStatus(read: () => Promise<MailStatus>): Promise<MailStatus | null> {
  try {
    return await read();
  } catch (e) {
    console.error('Mail status not readable', e instanceof Error ? e.name : 'unknown error');
    return null;
  }
}
