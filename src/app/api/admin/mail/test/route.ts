import { adminAudit, clockOf, err } from '@/lib/admin/common';
import { adminAction, adminOnlyMethod, emptyBody } from '@/lib/admin/route';
import { delegatedMailerFromEnv, isPlausibleAddress, type SendOutcome } from '@/lib/mail/graph';
import { mailTest } from '@/lib/mail/templates';

export const dynamic = 'force-dynamic';

const REFUSED: Record<Exclude<SendOutcome, 'sent'> | 'not_configured', string> = {
  not_configured: 'Mail is not configured (the GRAPH_* variables and MAIL_FROM).',
  key_invalid: 'MAIL_TOKEN_KEY is missing or invalid, so mail is off.',
  not_connected: 'Mail is not connected. Connect Outlook first.',
  needs_reconnect: 'Mail needs a reconnect. Connect Outlook again.',
  send_as_denied: 'Exchange refused the From address. Exchange must allow sending from aliases: Set-OrganizationConfig -SendFromAliasEnabled $true',
  failed: 'The test mail was not sent. Check the status above and the server log.',
};

/** Admin › Email › Send test mail: fixed text to MAIL_ADMIN_TO only; audit `mail_test` with the outcome. */
export const POST = adminAction<typeof emptyBody, Record<string, never>>(emptyBody, async (deps, admin) => {
  const at = clockOf(deps);
  const to = process.env.MAIL_ADMIN_TO?.trim();
  if (!to || !isPlausibleAddress(to)) return err(409, 'Set MAIL_ADMIN_TO to send a test mail.');
  const mailer = delegatedMailerFromEnv(deps.db, { now: deps.now });
  const outcome = mailer ? await mailer.sendChecked({ to, ...mailTest() }) : 'not_configured';
  try {
    await adminAudit(deps.db, at, admin, 'mail_test', null, null, { outcome });
  } catch (e) {
    // A mail that went out still answers ok; the missing audit row is logged by class only.
    console.error('Mail test not audited', e instanceof Error ? e.name : 'unknown error');
  }
  return outcome === 'sent' ? { ok: true, outcome } : err(409, REFUSED[outcome]);
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
