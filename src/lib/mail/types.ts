export type MailMessage = { to: string; subject: string; text: string; html?: string; replyTo?: string };

export interface Mailer {
  send(m: MailMessage): Promise<void>;
}

export class RecordingMailer implements Mailer {
  sent: MailMessage[] = [];

  async send(m: MailMessage): Promise<void> {
    this.sent.push({ ...m });
  }
}

export const noopMailer: Mailer = { send: async () => {} };
