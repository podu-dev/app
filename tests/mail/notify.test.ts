import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyAdmin, notifyUser } from '@/lib/mail/notify';
import { podLive, adminSyncCap } from '@/lib/mail/templates';
import { RecordingMailer } from '@/lib/mail/types';

beforeEach(() => {
  vi.stubEnv('MAIL_ADMIN_TO', 'admin@podu.dev');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('notify: the HTML version reaches the mailer', () => {
  it('notifyUser passes subject, text and html through', async () => {
    const mailer = new RecordingMailer();
    const content = podLive('alice');
    await notifyUser({ mailer }, 'alice@example.com', content);
    expect(mailer.sent).toEqual([{ to: 'alice@example.com', subject: content.subject, text: content.text, html: content.html }]);
    expect(mailer.sent[0].html).toContain('<!doctype html>');
  });

  it('notifyAdmin passes subject, text and html through', async () => {
    const mailer = new RecordingMailer();
    const content = adminSyncCap(3);
    await notifyAdmin({ mailer }, content);
    expect(mailer.sent).toEqual([{ to: 'admin@podu.dev', subject: content.subject, text: content.text, html: content.html }]);
  });
});
