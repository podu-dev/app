import type { RecordSet } from '@/lib/pods/records';
import { DNS_TTL_SECONDS } from '@/lib/pods/constants';
import type { DnsJournal, JournalRow } from './journal';
import {
  assertInScope,
  canonicalName,
  canonicalValue,
  desiredRecords,
  ownerIndex,
  ownerOf,
  parseMx,
  planRecordApply,
  planRecordDelete,
  recordKey,
  SYNC_DELETE_CAP,
  type SyncPlan,
  type ZoneRecord,
} from './plan';
import { assertNotProtected, assertSharedLabel, isSharedLabel } from './protected';
import { assertFence, DnsError, type DnsProvider, type ManagedSet, type SharedFence, type SharedValue } from './types';

export type SpaceshipConfig = { apiKey: string; apiSecret: string; domain: string; baseUrl: string; dryRun: boolean };

export const SPACESHIP_API_BASE = 'https://spaceship.dev/api/v1';
const REQUIRED = ['SPACESHIP_API_KEY', 'SPACESHIP_API_SECRET'] as const;

export function spaceshipConfigFromEnv(): SpaceshipConfig {
  const e = process.env;
  const missing = REQUIRED.filter((k) => !e[k]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  const baseUrl = (e.SPACESHIP_API_BASE || SPACESHIP_API_BASE).replace(/\/+$/, '');
  let https = false;
  try {
    https = new URL(baseUrl).protocol === 'https:';
  } catch {
    https = false;
  }
  if (!https) throw new Error('SPACESHIP_API_BASE must be an https URL');
  return { apiKey: e.SPACESHIP_API_KEY!, apiSecret: e.SPACESHIP_API_SECRET!, domain: e.SPACESHIP_DOMAIN || 'podu.dev', baseUrl, dryRun: e.DNS_DRY_RUN === '1' };
}

const TTL = DNS_TTL_SECONDS;
const TIMEOUT_MS = 8000;
const PAGE = 500;
const MAX_PAGES = 100;
const MAX_ITEMS = 500;
const DRY_RUN = 'DNS dry run: not applied';
const ZONE_CHANGED = 'Zone changed while listing; try again';
const CREDENTIALS_REJECTED = 'Spaceship credentials rejected: check the API key';
export const REASSERT_GRACE_MS = 2 * TIMEOUT_MS;

export type SpaceshipOptions = { clock?: () => Date };

type Method = 'GET' | 'PUT' | 'DELETE';
type Raw = Record<string, unknown>;
type Listed = ZoneRecord & { item: Raw };

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

function valueFields(type: string, raw: Raw): Raw | null {
  switch (type) {
    case 'A': return str(raw.address) !== undefined ? { address: raw.address } : null;
    case 'CNAME': return str(raw.cname) !== undefined ? { cname: raw.cname } : null;
    case 'NS': return str(raw.nameserver) !== undefined ? { nameserver: raw.nameserver } : null;
    case 'TXT': return str(raw.value) !== undefined ? { value: raw.value } : null;
    case 'MX': return typeof raw.preference === 'number' && str(raw.exchange) !== undefined ? { preference: raw.preference, exchange: raw.exchange } : null;
    default: return null;
  }
}

function valueText(type: string, fields: Raw): string {
  return type === 'MX' ? `${String(fields.preference)} ${String(fields.exchange)}` : String(Object.values(fields)[0]);
}

function parseItem(raw: Raw): Listed | null {
  const type = str(raw.type)?.toUpperCase();
  const name = str(raw.name);
  if (!type || name === undefined) return null;
  const group = (raw.group as Raw | undefined)?.type;
  const fields = valueFields(type, raw);
  const value = fields ? canonicalValue(type, valueText(type, fields)) : '';
  return {
    type,
    name: canonicalName(name),
    value,
    system: group !== 'custom',
    item: { type: str(raw.type), name, ...(fields ?? {}) },
  };
}

function putItem(r: JournalRow): Raw {
  const base = { type: r.type, name: r.name };
  switch (r.type) {
    case 'A': return { ...base, address: r.value, ttl: TTL };
    case 'CNAME': return { ...base, cname: r.value, ttl: TTL };
    case 'NS': return { ...base, nameserver: r.value, ttl: TTL };
    case 'TXT': return { ...base, value: r.value, ttl: TTL };
    case 'MX': {
      const mx = parseMx(r.value);
      if (!mx) throw new DnsError('Invalid record set', false);
      return { ...base, preference: mx.preference, exchange: mx.exchange, ttl: TTL };
    }
  }
}

const recordText = (r: { type: string; name: string; value: string }) => `${r.type} ${r.name} ${r.value}`;

export class SpaceshipDnsProvider implements DnsProvider {
  private requests = 0;

  constructor(
    private readonly config: SpaceshipConfig,
    private readonly journal: DnsJournal,
    private readonly fetchImpl: typeof fetch = fetch,
    options: SpaceshipOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
  }

  private readonly clock: () => Date;

  get domain(): string {
    return this.config.domain;
  }

  get requestCount(): number {
    return this.requests;
  }

  private get url() {
    return `${this.config.baseUrl}/dns/records/${encodeURIComponent(this.config.domain)}`;
  }

  private async call(method: Method, url: string, body?: unknown): Promise<Response> {
    const label = `Spaceship DNS ${method} records`;
    const headers: Record<string, string> = { 'X-API-Key': this.config.apiKey, 'X-API-Secret': this.config.apiSecret };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    this.requests++;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new DnsError(`${label} failed: network error`, true);
    }
    if (res.ok) return res;
    const status = res.status;
    if (status === 401 || status === 403) {
      console.error(CREDENTIALS_REJECTED);
      throw new DnsError(`${label} failed with status ${status}`, true);
    }
    if (status === 429) {
      const reset = res.headers.get('X-RateLimit-Reset');
      console.warn(reset && /^\d{1,12}$/.test(reset) ? `Spaceship DNS rate limit reached; resets at ${reset}` : 'Spaceship DNS rate limit reached');
    }
    throw new DnsError(`${label} failed with status ${status}`, status === 429 || status >= 500);
  }

  private async list(): Promise<Listed[]> {
    const label = 'Spaceship DNS GET records';
    const out: Listed[] = [];
    let skip = 0;
    let total: number | undefined;
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw new DnsError(`${label} returned too many pages`, false);
      const res = await this.call('GET', `${this.url}?take=${PAGE}&skip=${skip}&orderBy=name`);
      let data: { items?: unknown; total?: unknown };
      try {
        data = await res.json();
      } catch {
        throw new DnsError(`${label} returned an unreadable response`, true);
      }
      if (!data || !Array.isArray(data.items) || typeof data.total !== 'number') throw new DnsError(`${label} returned an unexpected response`, true);
      for (const raw of data.items as unknown[]) {
        const r = raw && typeof raw === 'object' ? parseItem(raw as Raw) : null;
        if (!r) throw new DnsError(`${label} returned an unexpected response`, true);
        out.push(r);
      }
      if (total !== undefined && data.total !== total) throw new DnsError(ZONE_CHANGED, true);
      total = data.total;
      skip += data.items.length;
      if (data.items.length === 0 || skip >= total) {
        if (out.length !== total) throw new DnsError(ZONE_CHANGED, true);
        return out;
      }
    }
  }

  private dryRun(deletes: Listed[], puts: JournalRow[]): boolean {
    if (!this.config.dryRun) return false;
    for (const d of deletes) console.info(`[dns dry-run] DELETE ${recordText(d)}`);
    for (const p of puts) console.info(`[dns dry-run] PUT ${recordText(p)}`);
    if (deletes.length + puts.length > 0) throw new DnsError(DRY_RUN, true);
    return true;
  }

  private async remove(deletes: Listed[]) {
    if (deletes.length === 0) return;
    if (deletes.length > MAX_ITEMS) throw new DnsError('Too many records in one change', false);
    await this.call('DELETE', this.url, deletes.map((d) => d.item));
  }

  async applyPod(podId: number, podName: string, sets: RecordSet[]): Promise<void> {
    const zone = this.config.domain;
    assertNotProtected(podName, zone);
    for (const s of sets) assertNotProtected(s.relativeName, zone);
    assertInScope(podName, sets);
    if (desiredRecords(podId, sets).length > MAX_ITEMS) throw new DnsError('Too many records in one change', false);

    const listed = await this.list();
    const plan = planRecordApply(podId, podName, sets, listed, await this.journal.all(), zone);
    if (this.dryRun(plan.deletes, plan.puts)) return;

    await this.remove(plan.deletes);
    await this.journal.drop(plan.dropRows);
    await this.journal.record(plan.puts);
    if (plan.puts.length) await this.call('PUT', this.url, { items: plan.puts.map(putItem) });
  }

  async deletePod(podId: number): Promise<void> {
    const zone = this.config.domain;
    const rows = (await this.journal.forPod(podId)).filter((r) => !isSharedLabel(r.name));
    for (const r of rows) assertNotProtected(r.name, zone);
    if (rows.length === 0) return;

    const plan = planRecordDelete(podId, await this.list(), rows, zone);
    if (this.dryRun(plan.deletes, [])) return;
    await this.remove(plan.deletes);
    await this.journal.drop(plan.dropRows);
  }

  async listZone(): Promise<ZoneRecord[]> {
    return (await this.list()).map(({ type, name, value, system }) => ({ type, name, value, system }));
  }

  async applySyncPlan(plan: Pick<SyncPlan, 'deletes' | 'dropJournal'> & { capped?: boolean }): Promise<{ deleted: number; dropped: number }> {
    const none = { deleted: 0, dropped: 0 };
    if (plan.capped || plan.deletes.length + plan.dropJournal.length === 0) return none;
    if (plan.deletes.length + plan.dropJournal.length > SYNC_DELETE_CAP) throw new DnsError('Sync plan is over the deletion cap', false);
    const zone = this.config.domain;
    for (const d of plan.deletes) assertNotProtected(d.name, zone);

    const keepFrom = new Date(this.clock().getTime() - REASSERT_GRACE_MS);
    const listed = await this.list();
    const journal = await this.journal.all();
    const owners = ownerIndex(journal);
    const recent = new Set(journal.filter((r) => r.writtenAt && r.writtenAt.getTime() >= keepFrom.getTime()).map(recordKey));
    const byKey = new Map<string, Listed>();
    for (const r of listed) if (!byKey.has(recordKey(r))) byKey.set(recordKey(r), r);
    const stillOwned = (row: JournalRow) => owners.get(recordKey(row)) === row.podId && !recent.has(recordKey(row));

    const deletes: Listed[] = [];
    const dropRows: JournalRow[] = [];
    for (const row of plan.deletes) {
      const r = byKey.get(recordKey(row));
      if (!r || ownerOf(r, owners) !== row.podId || recent.has(recordKey(row)) || deletes.includes(r)) continue;
      assertNotProtected(r.name, zone);
      deletes.push(r);
      dropRows.push(row);
    }
    const drops = plan.dropJournal.filter((row) => !byKey.has(recordKey(row)) && stillOwned(row));

    if (this.config.dryRun) {
      for (const d of deletes) console.info(`[dns dry-run] DELETE ${recordText(d)}`);
      for (const d of drops) console.info(`[dns dry-run] DROP JOURNAL ${recordText(d)}`);
      return none;
    }
    await this.remove(deletes);
    await this.journal.dropIfOlder(dropRows, keepFrom);
    const dropped = await this.journal.dropIfOlder(drops, keepFrom);
    return { deleted: deletes.length, dropped };
  }

  async listManaged(): Promise<ManagedSet[]> {
    const [listed, journal] = [await this.list(), await this.journal.all()];
    const owners = ownerIndex(journal);
    const sets = new Map<string, ManagedSet>();
    for (const r of listed) {
      const podId = ownerOf(r, owners);
      if (podId === null || isSharedLabel(r.name)) continue;
      const k = `${podId}/${r.type}/${r.name}`;
      const set = sets.get(k) ?? { relativeName: r.name, type: r.type as RecordSet['type'], values: [], podId };
      set.values.push(r.value);
      sets.set(k, set);
    }
    return [...sets.values()];
  }

  async applyShared(label: string, values: SharedValue[], stillMine: SharedFence): Promise<void> {
    assertSharedLabel(label);
    const journal = this.journal;
    const desired = new Map<string, JournalRow>();
    for (const v of values) {
      if (typeof v.value !== 'string' || v.value.trim() === '' || !Number.isSafeInteger(v.podId)) throw new DnsError('Invalid record set', false);
      const row: JournalRow = { podId: v.podId, type: 'TXT', name: label, value: v.value };
      desired.set(recordKey(row), row);
    }
    if (desired.size > MAX_ITEMS) throw new DnsError('Too many records in one change', false);

    const keepFrom = new Date(this.clock().getTime() - REASSERT_GRACE_MS);
    const listed = (await this.list()).filter((r) => r.type === 'TXT' && r.name === label);
    const rows = (await journal.all()).filter((r) => r.type === 'TXT' && canonicalName(r.name) === label);
    const owners = ownerIndex(rows);
    const inZone = new Set(listed.map(recordKey));
    const deletes = listed.filter((r) => ownerOf(r, owners) !== null && !desired.has(recordKey(r)));
    const dropRows = deletes.map((r): JournalRow => ({ podId: owners.get(recordKey(r))!, type: 'TXT', name: label, value: r.value }));
    const stale = rows.filter((r) => !inZone.has(recordKey(r)) && !desired.has(recordKey(r)));
    const moved = rows.filter((r) => desired.get(recordKey(r)) !== undefined && desired.get(recordKey(r))!.podId !== r.podId);
    const puts = [...desired.values()].filter((r) => !inZone.has(recordKey(r)));
    if (this.dryRun(deletes, puts)) return;

    if (deletes.length) assertFence(stillMine);
    await this.remove(deletes);
    await journal.drop(dropRows);
    await journal.dropIfOlder(stale, keepFrom);
    if (puts.length || moved.length) assertFence(stillMine);
    await journal.drop(moved);
    const movedKeys = new Set(moved.map(recordKey));
    await journal.record([...puts, ...[...desired.values()].filter((r) => movedKeys.has(recordKey(r)) && inZone.has(recordKey(r)))]);
    if (puts.length) {
      assertFence(stillMine);
      await this.call('PUT', this.url, { items: puts.map(putItem) });
    }
  }
}
