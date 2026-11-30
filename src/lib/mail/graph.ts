import { randomUUID } from 'node:crypto';
import type { Db } from '@/db/client';
import { MAIL_ENV_VARS, mailConfigFromEnv, type MailConfig } from './config';
import { isSameMailbox, isSendAsCode, markNeedsReconnect, readConnection, recordError, recordOk, type MailRow } from './connection';
import { lateFetch, networkCode, safeCode, TIMEOUT_MS } from './oauth';
import { cachedAccessToken, refreshRow } from './token';
import { loadMailKey, type MailKey } from './token-crypto';
import type { MailMessage, Mailer } from './types';

const SEND_URL = 'https://graph.microsoft.com/v1.0/me/sendMail';
const LOG = 'Mail not sent:';
const MAX_POSTS = 3;
const MAX_REFRESHES = 2;

export type SendOutcome = 'sent' | 'not_connected' | 'needs_reconnect' | 'key_invalid' | 'send_as_denied' | 'failed';

export function isPlausibleAddress(a: string): boolean {
  return a.length <= 254 && /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(a) && !/[\u0000-\u001f\u007f]/.test(a);
}

const recipient = (address: string) => ({ emailAddress: { address } });

type Token = { ok: true; token: string; fresh: boolean; version: number; generation: Date | null } | { ok: false; outcome: SendOutcome };

export type DelegatedMailerOptions = {
  db: Db;
  config: MailConfig;
  key: MailKey | null;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

function ownMessageId(from: string): string | null {
  const domain = from.split('@')[1];
  return domain && /^[a-z0-9.-]+$/i.test(domain) ? `<${randomUUID()}@${domain.toLowerCase()}>` : null;
}

export class DelegatedMailer implements Mailer {
  private readonly db: Db;
  private readonly config: MailConfig;
  private readonly key: MailKey | null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly warned = new Set<string>();
  private readonly inflight = new Map<number, Promise<Token | 'lost'>>();

  constructor(o: DelegatedMailerOptions) {
    this.db = o.db;
    this.config = o.config;
    this.key = o.key;
    this.fetchImpl = o.fetchImpl ?? lateFetch;
    this.now = o.now ?? (() => new Date());
  }

  async send(m: MailMessage): Promise<void> {
    await this.sendChecked(m);
  }

  async sendChecked(m: MailMessage): Promise<SendOutcome> {
    if (!isPlausibleAddress(m.to) || (m.replyTo !== undefined && !isPlausibleAddress(m.replyTo))) {
      console.error(LOG, 'invalid recipient address');
      return 'failed';
    }
    if (!this.key) {
      this.once('key', 'Mail is off: MAIL_TOKEN_KEY is missing or invalid; not sending');
      return 'key_invalid';
    }
    try {
      return await this.deliver(this.key, m);
    } catch (e) {
      console.error(LOG, e instanceof Error ? e.name : 'unknown error');
      return 'failed';
    }
  }

  private once(id: string, text: string) {
    if (this.warned.has(id)) return;
    this.warned.add(id);
    console.error(text);
  }

  private async deliver(key: MailKey, m: MailMessage): Promise<SendOutcome> {
    const budget = { refreshes: 0 };
    let staleVersion: number | undefined;
    let fresh401 = 0;
    let generation: Date | null = null;
    let messageId: string | null = ownMessageId(this.config.from);
    for (let posts = 0; posts < MAX_POSTS; posts++) {
      const tok = await this.accessToken(key, budget, staleVersion);
      if (!tok.ok) return tok.outcome;
      generation = tok.generation;
      let res: Response;
      try {
        res = await this.post(tok.token, m, messageId);
      } catch (e) {
        const code = networkCode(e);
        await this.record(tok.generation, (g) => recordError(this.db, code, this.now(), g));
        console.error(LOG, `sendMail did not answer (${code})`);
        return 'failed';
      }
      if (res.status === 400 && messageId !== null) {
        this.once('message_id', `sendMail refused the request with our Message-ID (${await errorCode(res)}); sending without it`);
        messageId = null;
        continue;
      }
      if (res.status !== 401) return this.settle(res, tok.generation);
      if (tok.fresh && ++fresh401 >= 2) return this.grantGone(tok.version, await errorCode(res), tok.generation);
      staleVersion = tok.version;
    }
    await this.record(generation, (g) => recordError(this.db, 'http_401', this.now(), g));
    console.error(LOG, 'sendMail kept refusing the token (status 401)');
    return 'failed';
  }

  private async settle(res: Response, generation: Date | null): Promise<SendOutcome> {
    const at = this.now();
    if (res.ok) {
      await this.record(generation, (g) => recordOk(this.db, at, g));
      this.warned.clear();
      return 'sent';
    }
    const code = await errorCode(res);
    await this.record(generation, (g) => recordError(this.db, code, at, g));
    if (isSendAsCode(code)) {
      console.error(LOG, `Exchange refused the From alias (status ${res.status}, ${code})`);
      return 'send_as_denied';
    }
    console.error(LOG, `sendMail failed with status ${res.status} (${code})`);
    return 'failed';
  }

  private async record(generation: Date | null, write: (g: Date) => Promise<void>): Promise<void> {
    if (!generation) return;
    try {
      await write(generation);
    } catch (e) {
      console.error('Mail send result not recorded:', e instanceof Error ? e.name : 'unknown error');
    }
  }

  private async grantGone(version: number, code: string, generation: Date | null): Promise<SendOutcome> {
    if (await markNeedsReconnect(this.db, version, code, this.now())) {
      console.error(LOG, 'sendMail refused the new token twice (status 401); mail needs a reconnect in Admin > Email');
      return 'needs_reconnect';
    }
    const row = await readConnection(this.db);
    if (row?.status === 'needs_reconnect') return 'needs_reconnect';
    await this.record(generation, (g) => recordError(this.db, 'http_401', this.now(), g));
    console.error(LOG, 'sendMail refused the new token twice (status 401)');
    return 'failed';
  }

  private post(token: string, m: MailMessage, messageId: string | null): Promise<Response> {
    const message: Record<string, unknown> = {
      subject: m.subject,
      body: m.html !== undefined ? { contentType: 'HTML', content: m.html } : { contentType: 'Text', content: m.text },
      toRecipients: [recipient(m.to)],
      from: recipient(this.config.from),
    };
    if (m.replyTo !== undefined) message.replyTo = [recipient(m.replyTo)];
    if (messageId !== null) message.internetMessageId = messageId;
    return this.fetchImpl(SEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, saveToSentItems: false }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  private async accessToken(key: MailKey, budget: { refreshes: number }, staleVersion?: number): Promise<Token> {
    for (;;) {
      const row = await readConnection(this.db);
      if (!row || row.status === 'disconnected') {
        this.once('not_connected', 'Mail is not connected (Admin > Email); not sending');
        return { ok: false, outcome: 'not_connected' };
      }
      if (!isSameMailbox(row, this.config.mailbox)) {
        this.once('mailbox', 'Mail is not connected: the connected mailbox differs from GRAPH_MAILBOX (Admin > Email); not sending');
        return { ok: false, outcome: 'not_connected' };
      }
      if (row.status === 'needs_reconnect') {
        this.once('needs_reconnect', 'Mail needs a reconnect (Admin > Email); not sending');
        return { ok: false, outcome: 'needs_reconnect' };
      }
      const cached = row.version !== staleVersion ? cachedAccessToken(key, row, this.now()) : null;
      if (cached) return { ok: true, token: cached, fresh: false, version: row.version, generation: row.connectedAt };
      if (budget.refreshes >= MAX_REFRESHES) {
        await this.record(row.connectedAt, (g) => recordError(this.db, 'refresh_limit', this.now(), g));
        console.error(LOG, 'the token refresh limit for one send was reached');
        return { ok: false, outcome: 'failed' };
      }
      budget.refreshes++;
      const r = await this.sharedRefresh(key, row);
      if (r !== 'lost') return r;
    }
  }

  private sharedRefresh(key: MailKey, row: MailRow): Promise<Token | 'lost'> {
    let p = this.inflight.get(row.version);
    if (!p) {
      p = this.refresh(key, row).finally(() => this.inflight.delete(row.version));
      this.inflight.set(row.version, p);
    }
    return p;
  }

  private async refresh(key: MailKey, row: MailRow): Promise<Token | 'lost'> {
    const at = this.now();
    const r = await refreshRow(this.db, this.config, key, row, this.fetchImpl, at);
    if (r.ok) return { ok: true, token: r.token, fresh: true, version: r.version, generation: row.connectedAt };
    if (r.lost) return 'lost';
    if (r.unreadable) {
      await this.record(row.connectedAt, (g) => recordError(this.db, r.code, at, g));
      this.once('unreadable', `Mail needs a reconnect (Admin > Email): the stored token can't be read (${r.code}); not sending`);
      return { ok: false, outcome: 'needs_reconnect' };
    }
    if (r.reconnect) {
      if (!(await markNeedsReconnect(this.db, row.version, r.code, at))) return 'lost';
      console.error(LOG, `the token refresh was refused (${r.code}); mail needs a reconnect in Admin > Email`);
      return { ok: false, outcome: 'needs_reconnect' };
    }
    await this.record(row.connectedAt, (g) => recordError(this.db, r.code, at, g));
    console.error(LOG, `the token refresh failed (${r.code})`);
    return { ok: false, outcome: 'failed' };
  }
}

async function errorCode(res: Response): Promise<string> {
  let data: { error?: { code?: unknown } } | null = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return safeCode(data?.error?.code, res.status);
}

class UnconfiguredMailer implements Mailer {
  private warned = false;

  async send(): Promise<void> {
    if (this.warned) return;
    this.warned = true;
    console.error(`Mail is not configured (${MAIL_ENV_VARS.join(', ')} or MAIL_TOKEN_KEY missing); not sending`);
  }
}

export function delegatedMailerFromEnv(db: Db, o: { fetchImpl?: typeof fetch; now?: () => Date } = {}): DelegatedMailer | null {
  const config = mailConfigFromEnv();
  if (!config) return null;
  const key = loadMailKey(process.env.MAIL_TOKEN_KEY);
  return new DelegatedMailer({ db, config, key: key.ok ? key.key : null, ...o });
}

export function mailerFromEnv(db: Db): Mailer {
  return delegatedMailerFromEnv(db) ?? new UnconfiguredMailer();
}
