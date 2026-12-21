/** `text` is the plain-text version; `html`, when given, is the body that is sent. */
export type MailMessage = { to: string; subject: string; text: string; html?: string; replyTo?: string };

/** Sends one message (HTML when `html` is given, else plain text). Never throws: a failed send is logged and must not fail the user's request. */
export interface Mailer {
  send(m: MailMessage): Promise<void>;
}

/** Test fake: keeps every message instead of sending it. */
export class RecordingMailer implements Mailer {
  sent: MailMessage[] = [];

  async send(m: MailMessage): Promise<void> {
    this.sent.push({ ...m });
  }
}

export const noopMailer: Mailer = { send: async () => {} };
