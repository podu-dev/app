import type { Db } from '@/db/client';
import type { MailConfig } from '@/lib/mail/config';
import { isSameMailbox, readConnection, type MailRow } from '@/lib/mail/connection';
import { lateFetch, networkCode, safeCode } from '@/lib/mail/oauth';
import { hasFilesScope } from '@/lib/mail/scopes';
import { cachedAccessToken, refreshRow } from '@/lib/mail/token';
import type { MailKey } from '@/lib/mail/token-crypto';
import { BACKUP_DAYS } from '@/lib/retention';
import { BACKUP_FILE_RE, backupFileName, buildBackupFile } from './file';
import { readSnapshot } from './tables';

export const ONEDRIVE_FOLDER = 'Podu backups';
const DRIVE = 'https://graph.microsoft.com/v1.0/me/drive';
const FOLDER = `${DRIVE}/root:/${encodeURIComponent(ONEDRIVE_FOLDER)}`;
const GRAPH_ORIGIN = 'https://graph.microsoft.com/';
export const SIMPLE_MAX_BYTES = 4 * 1024 * 1024;
export const CHUNK_UNIT = 320 * 1024;
export const CHUNK_BYTES = 30 * CHUNK_UNIT;
export const ONEDRIVE_MIN_START_MS = 15_000;
export const REQUEST_TIMEOUT_MS = 20_000;
const MIN_REQUEST_MS = 3_000;
const MAX_LIST_PAGES = 20;
const ITEM_ID_RE = /^(?!\.+$)[A-Za-z0-9!._-]{1,256}$/;
const LOG = 'OneDrive backup:';

export type OneDriveStatus = 'uploaded' | 'not-allowed' | 'not-connected' | 'error' | 'skipped-budget';
export type OneDriveResult = {
  status: OneDriveStatus;
  day: string;
  code?: string;
  bytes?: number;
  pruned?: number;
  pruneError?: string;
};

export type OneDriveBudget = { budgetMs: number; elapsedMs: () => number };
export type OneDriveOptions = {
  config: MailConfig | null;
  key: MailKey | null;
  budget: OneDriveBudget;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
  simpleMaxBytes?: number;
  chunkBytes?: number;
};

class StepError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null = null,
  ) {
    super('OneDrive step failed');
    this.name = 'StepError';
  }
}
class OutOfTime extends Error {
  constructor() {
    super('Out of time');
    this.name = 'OutOfTime';
  }
}

export type UploadCtx = { fetchImpl: typeof fetch; timeoutMs: number; left: () => number };
type Ctx = UploadCtx;

export const uploadCtx = (budget: OneDriveBudget, fetchImpl: typeof fetch = lateFetch, timeoutMs = REQUEST_TIMEOUT_MS): UploadCtx => ({
  fetchImpl,
  timeoutMs,
  left: () => budget.budgetMs - budget.elapsedMs(),
});

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

async function graphCode(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: { code?: unknown } } | null;
    return safeCode(data?.error?.code, res.status);
  } catch {
    return `http_${res.status}`;
  }
}

async function request(ctx: Ctx, url: string, init: RequestInit & { token?: string }): Promise<Response> {
  const left = ctx.left();
  if (left < MIN_REQUEST_MS) throw new OutOfTime();
  const { token, headers, ...rest } = init;
  try {
    return await ctx.fetchImpl(url, {
      ...rest,
      headers: { ...(headers as Record<string, string> | undefined), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(Math.min(ctx.timeoutMs, left - 1_000)),
    });
  } catch (e) {
    throw new StepError(networkCode(e));
  }
}

async function failed(res: Response): Promise<never> {
  throw new StepError(await graphCode(res), res.status);
}

const itemPath = (name: string) => `${FOLDER}/${encodeURIComponent(name)}`;

async function ensureFolder(ctx: Ctx, token: string): Promise<void> {
  const res = await request(ctx, `${DRIVE}/root/children`, {
    method: 'POST',
    token,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: ONEDRIVE_FOLDER, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
  });
  if (res.ok || res.status === 409) return;
  await failed(res);
}

export async function uploadFile(ctx: Ctx, token: string, name: string, body: Buffer, o: { simpleMaxBytes?: number; chunkBytes?: number } = {}): Promise<void> {
  if (!BACKUP_FILE_RE.test(name)) throw new StepError('bad_name');
  if (body.length < (o.simpleMaxBytes ?? SIMPLE_MAX_BYTES)) {
    const res = await request(ctx, `${itemPath(name)}:/content?@microsoft.graph.conflictBehavior=replace`, {
      method: 'PUT',
      token,
      headers: { 'Content-Type': 'application/gzip' },
      body: new Uint8Array(body),
    });
    if (!res.ok) await failed(res);
    return;
  }
  const chunk = o.chunkBytes ?? CHUNK_BYTES;
  if (chunk <= 0 || chunk % CHUNK_UNIT !== 0) throw new StepError('bad_chunk_size');
  await ensureFolder(ctx, token);
  const res = await request(ctx, `${itemPath(name)}:/createUploadSession`, {
    method: 'POST',
    token,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }),
  });
  if (!res.ok) await failed(res);
  let uploadUrl: unknown;
  try {
    uploadUrl = ((await res.json()) as { uploadUrl?: unknown }).uploadUrl;
  } catch {
    uploadUrl = null;
  }
  if (typeof uploadUrl !== 'string' || !isHttps(uploadUrl)) throw new StepError('bad_upload_session');
  for (let start = 0; start < body.length; start += chunk) {
    const end = Math.min(start + chunk, body.length);
    const part = await request(ctx, uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Range': `bytes ${start}-${end - 1}/${body.length}` },
      body: new Uint8Array(body.subarray(start, end)),
    });
    const last = end === body.length;
    if (last ? !(part.status === 200 || part.status === 201) : part.status !== 202) await failed(part);
  }
}

const isHttps = (u: string): boolean => {
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
};

export type DriveItem = { id?: unknown; name?: unknown; file?: unknown; folder?: unknown };

export function pruneList(items: DriveItem[], today: string, keep = BACKUP_DAYS): string[] {
  const todayName = backupFileName(today);
  const backups = items
    .filter((i) => typeof i.name === 'string' && BACKUP_FILE_RE.test(i.name) && typeof i.id === 'string' && ITEM_ID_RE.test(i.id))
    .filter((i) => typeof i.file === 'object' && i.file !== null && (i.folder === undefined || i.folder === null))
    .map((i) => ({ id: i.id as string, name: i.name as string }))
    .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  return backups.slice(Math.max(1, keep)).filter((b) => b.name !== todayName).map((b) => b.id);
}

async function listBackups(ctx: Ctx, token: string): Promise<DriveItem[]> {
  const out: DriveItem[] = [];
  let url: string | null = `${FOLDER}:/children?$select=id,name,file,folder&$top=200`;
  for (let page = 0; url; page++) {
    if (page >= MAX_LIST_PAGES) throw new StepError('too_many_pages');
    const res = await request(ctx, url, { method: 'GET', token });
    if (!res.ok) await failed(res);
    let data: { value?: unknown; '@odata.nextLink'?: unknown };
    try {
      data = (await res.json()) as typeof data;
    } catch {
      throw new StepError('bad_list_response');
    }
    if (!Array.isArray(data.value)) throw new StepError('bad_list_response');
    out.push(...(data.value as DriveItem[]).filter((v) => typeof v === 'object' && v !== null));
    const next = data['@odata.nextLink'];
    url = typeof next === 'string' && next.startsWith(GRAPH_ORIGIN) ? next : null;
    if (typeof next === 'string' && !url) throw new StepError('bad_next_link');
  }
  return out;
}

async function prune(ctx: Ctx, token: string, today: string): Promise<number> {
  const ids = pruneList(await listBackups(ctx, token), today);
  let n = 0;
  for (const id of ids) {
    const res = await request(ctx, `${DRIVE}/items/${encodeURIComponent(id)}`, { method: 'DELETE', token });
    if (!(res.ok || res.status === 404)) await failed(res);
    n++;
  }
  return n;
}

type GraphToken = { ok: true; token: string; fresh: boolean; row: MailRow } | { ok: false; result: Omit<OneDriveResult, 'day'> };

async function connectedRow(db: Db, config: MailConfig): Promise<MailRow | null> {
  const row = await readConnection(db);
  return row && row.status === 'connected' && isSameMailbox(row, config.mailbox) ? row : null;
}

async function graphToken(db: Db, config: MailConfig, key: MailKey, row: MailRow, fetchImpl: typeof fetch, now: Date, force: boolean): Promise<GraphToken> {
  const cached = force ? null : cachedAccessToken(key, row, now);
  if (cached) return { ok: true, token: cached, fresh: false, row };
  const r = await refreshRow(db, config, key, row, fetchImpl, now);
  if (r.ok) return { ok: true, token: r.token, fresh: true, row };
  if (r.lost) {
    const again = await connectedRow(db, config);
    const token = again && again.version !== row.version ? cachedAccessToken(key, again, now) : null;
    return token && again ? { ok: true, token, fresh: true, row: again } : { ok: false, result: { status: 'error', code: 'refresh_lost' } };
  }
  return { ok: false, result: { status: 'error', code: r.code } };
}

export async function runOneDriveBackup(deps: { db: Db; now?: () => Date }, o: OneDriveOptions): Promise<OneDriveResult> {
  const now = (deps.now ?? (() => new Date()))();
  const day = utcDay(now);
  const ctx = uploadCtx(o.budget, o.fetchImpl, o.requestTimeoutMs);
  try {
    if (!o.config || !o.key) return { status: 'not-connected', day };
    const row = await connectedRow(deps.db, o.config);
    if (!row) return { status: 'not-connected', day };
    if (!hasFilesScope(row.grantedScopes)) return { status: 'not-allowed', day };
    if (ctx.left() < ONEDRIVE_MIN_START_MS) return { status: 'skipped-budget', day };

    let tok = await graphToken(deps.db, o.config, o.key, row, ctx.fetchImpl, now, false);
    if (!tok.ok) {
      console.error(LOG, `no token (${tok.result.code})`);
      return { ...tok.result, day };
    }
    const file = buildBackupFile(await readSnapshot(deps.db), day, now);
    try {
      await uploadFile(ctx, tok.token, file.name, file.body, o);
    } catch (e) {
      if (!(e instanceof StepError && e.status === 401 && !tok.fresh)) throw e;
      tok = await graphToken(deps.db, o.config, o.key, tok.row, ctx.fetchImpl, now, true);
      if (!tok.ok) {
        console.error(LOG, `no token (${tok.result.code})`);
        return { ...tok.result, day };
      }
      await uploadFile(ctx, tok.token, file.name, file.body, o);
    }
    const out: OneDriveResult = { status: 'uploaded', day, bytes: file.body.length };
    try {
      out.pruned = await prune(ctx, tok.token, day);
    } catch (e) {
      out.pruneError = e instanceof StepError ? e.code : e instanceof OutOfTime ? 'skipped-budget' : 'error';
      console.error(LOG, `old copies not cleaned up (${out.pruneError})`);
    }
    return out;
  } catch (e) {
    if (e instanceof OutOfTime) return { status: 'skipped-budget', day };
    const code = e instanceof StepError ? e.code : e instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(e.name) ? e.name : 'error';
    console.error(LOG, `upload failed (${code})`);
    return { status: 'error', day, code };
  }
}
