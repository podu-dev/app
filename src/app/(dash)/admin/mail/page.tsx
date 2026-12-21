import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { KvList } from '@/components/ui/kv-list';
import btn from '@/components/button.module.css';
import { pathWithQuery, requireAdminPage } from '@/lib/auth/require';
import { getDeps } from '@/lib/deps';
import { MAIL_RESULTS, type MailResult } from '@/lib/mail/config';
import { readOrNull } from '@/lib/admin/health';
import { oneDriveLine, readOneDriveFacts } from '@/lib/admin/onedrive-status';
import { getMailStatus, type MailStatus } from '@/lib/mail/connection';
import { adminMetadata, param, type SearchParams } from '../shell';
import { AdminPage, Panel, stamp } from '../ops-ui';
import { ForgetResult } from './forget-result';
import { MailActions } from './mail-actions';
import { readMailStatus } from './status';
import s from '../ops.module.css';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Email');

const SEND_AS_HINT = 'Exchange must allow sending from aliases:';
const SEND_AS_COMMAND = 'Set-OrganizationConfig -SendFromAliasEnabled $true';

const RESULT: Record<MailResult, { text: (mailbox: string) => string; ok: boolean }> = {
  connected: { ok: true, text: (m) => `Connected as ${m}. Send a test email to check that mail goes out.` },
  wrong_mailbox: { ok: false, text: (m) => `Sign in as ${m}. That account was not saved.` },
  denied: { ok: false, text: () => 'The Microsoft sign-in was cancelled or refused. Nothing was saved.' },
  setup: { ok: false, text: () => "Microsoft refused the sign-in because of the app setup (consent or permissions). Check the Entra app 'Podu App Mail'." },
  expired: { ok: false, text: () => 'The sign-in took too long or was already used. Start again with Connect Outlook.' },
  failed: { ok: false, text: () => 'The sign-in could not be finished. Nothing was saved. Please try again.' },
  config: { ok: false, text: () => 'Mail settings are missing: the GRAPH_* variables, MAIL_FROM, MAIL_TOKEN_KEY and AUTH_URL must all be set.' },
  blocked: { ok: false, text: () => 'The request was blocked. Open Admin › Email on the dashboard address and try again.' },
};

const STATE: Record<MailStatus['state'], { word: string; tone: BadgeTone }> = {
  off_config: { word: 'Off', tone: 'warn' },
  off_key: { word: 'Off', tone: 'warn' },
  not_connected: { word: 'Not connected', tone: 'warn' },
  connected: { word: 'Connected', tone: 'ok' },
  needs_reconnect: { word: 'Needs reconnect', tone: 'bad' },
};

/** `expected` = GRAPH_MAILBOX, the account every instruction names; st.mailbox is only the stored connection's. */
function stateText(st: MailStatus, expected: string): string {
  switch (st.state) {
    case 'off_config':
      return 'Mail is not configured. Set GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET, GRAPH_MAILBOX and MAIL_FROM.';
    case 'off_key':
      return 'MAIL_TOKEN_KEY is missing or invalid (it must be 32 random bytes in base64). No mail is sent and no token is stored.';
    case 'not_connected':
      return st.problem === 'mailbox_differs'
        ? `The connected mailbox differs from GRAPH_MAILBOX, so no mail is sent. Connect again as ${expected}.`
        : `No mail is sent until ${expected} is connected.`;
    case 'connected':
      return `Sending as ${st.mailbox ?? expected} since ${stamp(st.connectedAt)}.`;
    case 'needs_reconnect':
      if (st.problem === 'key_changed') return 'The token key changed, so the stored sign-in can no longer be read. Connect again.';
      if (st.problem === 'token_unreadable') return "The stored token can't be read; connect again.";
      return 'Microsoft no longer accepts the sign-in. No mail is sent until you connect again.';
  }
}

const dash = <span className={s.muted}>None</span>;

/** Admin › Email: the Outlook connection that sends every Podu email. */
export default async function AdminMailPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  await requireAdminPage(pathWithQuery('/admin/mail', sp));
  const raw = param(sp, 'result');
  const result = (MAIL_RESULTS as readonly string[]).includes(raw) ? (raw as MailResult) : null;
  const st = await readMailStatus(() => getMailStatus(getDeps().db));
  const oneDrive = st ? await readOrNull('OneDrive backup status', () => readOneDriveFacts(getDeps().db)) : null;
  const expected = st?.expectedMailbox ?? 'the mailbox';
  const from = process.env.MAIL_FROM?.trim() || null;
  const testTo = process.env.MAIL_ADMIN_TO?.trim() || null;
  const showSince = st?.state === 'connected' || st?.state === 'needs_reconnect';
  const canConnect = st !== null && !st.authUrlMissing && (st.state === 'not_connected' || st.state === 'connected' || st.state === 'needs_reconnect');
  // Disconnect needs no key or settings: stale sealed tokens can always be cleared.
  const linked = st?.linked ?? false;
  const canTest = st?.state === 'connected';
  return (
    <AdminPage
      title="Email"
      sub={
        <>
          Podu sends every email (claim notices, reminders, request decisions, takedowns) {from ? <>from <b>{from}</b>, </> : null}through {st?.expectedMailbox ? `the ${st.expectedMailbox} mailbox` : 'the mailbox'} connected here. The
          sign-in is kept encrypted.
        </>
      }
    >
      {result && (
        <Callout tone={RESULT[result].ok ? 'ok' : 'bad'} role={RESULT[result].ok ? 'status' : 'alert'}>
          {RESULT[result].text(expected)}
        </Callout>
      )}
      {result && <ForgetResult />}
      {st === null ? (
        <Callout tone="bad" role="alert">
          The mail status could not be read. Check that database migration 0007 has been applied.
        </Callout>
      ) : (
        <Panel
          id="mail-status"
          title="Outlook connection"
          aside={
            <Badge tone={st.state === 'connected' && st.failing ? 'warn' : STATE[st.state].tone} dot={st.state === 'connected'}>
              {STATE[st.state].word}
            </Badge>
          }
          foot={
            canConnect || canTest || linked ? (
              <>
                {canConnect && (
                  <form method="post" action="/api/admin/mail/connect">
                    <button type="submit" className={`${linked ? btn.secondary : btn.primary} ${btn.sm}`}>
                      {linked ? 'Reconnect Outlook' : 'Connect Outlook'}
                    </button>
                  </form>
                )}
                <MailActions canTest={canTest} canDisconnect={linked} testTo={testTo} />
              </>
            ) : undefined
          }
        >
          <div className={s.panelBody}>
            <p className={s.small}>{stateText(st, expected)}</p>
            {oneDrive && <p className={s.small}>{oneDriveLine(st.state, oneDrive).text}</p>}
            {st.failing && (
              <Callout tone="bad" role="alert">
                Connected, but the last send failed{st.lastErrorCode ? ` (${st.lastErrorCode})` : ''}.
              </Callout>
            )}
            <KvList
              items={[
                { key: 'mailbox', label: 'Connected mailbox', value: st.mailbox ? <span className={s.mono}>{st.mailbox}</span> : dash },
                { key: 'from', label: 'Sends as', value: from ? <span className={s.mono}>{from}</span> : <span className={s.muted}>MAIL_FROM not set</span> },
                ...(showSince ? [{ key: 'since', label: 'Connected since', value: stamp(st.connectedAt) }] : []),
                { key: 'ok', label: 'Last send OK', value: st.lastOkAt ? stamp(st.lastOkAt) : dash },
                {
                  key: 'err',
                  label: 'Last failure',
                  value: st.lastErrorAt ? (
                    <>
                      {stamp(st.lastErrorAt)}
                      {st.lastErrorCode && <span className={s.mono}> ({st.lastErrorCode})</span>}
                    </>
                  ) : (
                    dash
                  ),
                },
                { key: 'token', label: 'Token', value: linked ? 'Stored encrypted' : dash },
              ]}
            />
            {st.authUrlMissing && (
              <p className={s.small} role="note">
                AUTH_URL needed: set it to the dashboard origin (https://dash.podu.dev) before connecting Outlook.
              </p>
            )}
            {st.sendAsDenied && (
              <p className={s.small} role="note">
                Exchange refused the From address. {SEND_AS_HINT} <code className={s.mono}>{SEND_AS_COMMAND}</code>
              </p>
            )}
            {canConnect && <p className={s.note}>Sign in as {expected} when Microsoft asks.</p>}
          </div>
        </Panel>
      )}
      <Callout tone="warn" title="If Microsoft stops accepting the sign-in,">
        this page and Admin Overview show Needs reconnect, and no email goes out until you sign in again{st?.expectedMailbox ? ` as ${st.expectedMailbox}` : ''}.
      </Callout>
    </AdminPage>
  );
}
