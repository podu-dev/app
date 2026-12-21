import type { RecordSet } from '@/lib/pods/records';
import { DNS_TTL_SECONDS } from '@/lib/pods/constants';
import { assertInScope, planApply, planDelete, type ExistingSet, type SetKey } from './plan';
import { assertNotProtected, assertSharedLabel } from './protected';
import { assertFence, DnsError, type DnsProvider, type ManagedSet, type SharedFence, type SharedValue } from './types';

export type AzureConfig = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  subscriptionId: string;
  resourceGroup: string;
  zone: string;
  dryRun: boolean;
};

const ENV_VARS = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_SUBSCRIPTION_ID', 'AZURE_DNS_RESOURCE_GROUP', 'AZURE_DNS_ZONE'] as const;

/** Reads the environment only when called. Error lists names of missing vars, never values. */
export function azureConfigFromEnv(): AzureConfig {
  const missing = ENV_VARS.filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  const e = process.env;
  return {
    tenantId: e.AZURE_TENANT_ID!,
    clientId: e.AZURE_CLIENT_ID!,
    clientSecret: e.AZURE_CLIENT_SECRET!,
    subscriptionId: e.AZURE_SUBSCRIPTION_ID!,
    resourceGroup: e.AZURE_DNS_RESOURCE_GROUP!,
    zone: e.AZURE_DNS_ZONE!,
    dryRun: e.DNS_DRY_RUN === '1',
  };
}

const ARM = 'https://management.azure.com';
const API = 'api-version=2018-05-01';
const TTL = DNS_TTL_SECONDS;
const TIMEOUT_MS = 8000;
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const MAX_PAGES = 100;
const TYPES = ['CNAME', 'A', 'MX', 'TXT', 'NS'] as const;
// An MX value as Podu stores it in a RecordSet: "<priority 0-65535> <host>".
const MX_VALUE_RE = /^(0|[1-9][0-9]{0,4}) ([^\s]+)$/;

type AzureSet = { name?: unknown; type?: unknown; etag?: unknown; properties?: Record<string, unknown> };

const isOurType = (t: string): t is RecordSet['type'] => (TYPES as readonly string[]).includes(t);
const retryableStatus = (s: number) => s === 429 || s >= 500;
// Logged (never with the secret or response body) when Azure refuses our credentials. Retryable on purpose: an
// expired client secret is an outage to fix, not a reason to refuse the user's name.
const CREDENTIALS_REJECTED = 'Azure DNS credentials rejected — renew the client secret';
const DRY_RUN = 'DNS dry run: not applied';
/** Metadata tag of a shared verification set (`_vercel`). Never a pod id: the set holds values of many pods. */
export const SHARED_TAG = 'podu-shared';
/** Extra attempts after a 412 (the set changed between our GET and our conditional write). */
export const SHARED_RETRIES = 3;

function valuesOf(type: RecordSet['type'], p: Record<string, unknown>): string[] {
  const arr = (k: string) => (Array.isArray(p[k]) ? (p[k] as Record<string, unknown>[]) : []);
  switch (type) {
    case 'CNAME': {
      const c = (p.CNAMERecord as { cname?: unknown } | undefined)?.cname;
      return typeof c === 'string' ? [c] : [];
    }
    case 'A': return arr('ARecords').map((r) => String(r.ipv4Address));
    case 'MX': return arr('MXRecords').map((r) => `${String(r.preference)} ${String(r.exchange)}`);
    case 'NS': return arr('NSRecords').map((r) => String(r.nsdname));
    case 'TXT': return arr('TXTRecords').map((r) => (Array.isArray(r.value) ? r.value.join('') : ''));
  }
}

function mxRecord(v: string) {
  const m = MX_VALUE_RE.exec(v);
  const preference = m ? Number(m[1]) : NaN;
  if (!m || preference > 65535) throw new DnsError('Invalid record set', false);
  return { preference, exchange: m[2] };
}

/**
 * One TXT value as Azure REST wants it: consecutive strings of at most 255 characters ("When calling the Azure DNS
 * REST API, you need to specify each TXT string separately", https://learn.microsoft.com/en-us/azure/dns/dns-zones-records;
 * RFC 1035 §3.3 character-strings). Resolvers join them again (RFC 7208 §3.3), as valuesOf does on read.
 */
export const TXT_STRING_MAX = 255;
function txtStrings(v: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < v.length; i += TXT_STRING_MAX) out.push(v.slice(i, i + TXT_STRING_MAX));
  return out.length ? out : [v];
}

function bodyOf(podId: number, s: RecordSet) {
  if (!s.values.length || (s.type === 'CNAME' && s.values.length !== 1)) throw new DnsError('Invalid record set', false);
  const props: Record<string, unknown> = { TTL, metadata: { 'managed-by': 'podu', 'pod-id': String(podId) } };
  switch (s.type) {
    case 'CNAME': props.CNAMERecord = { cname: s.values[0] }; break;
    case 'A': props.ARecords = s.values.map((ipv4Address) => ({ ipv4Address })); break;
    case 'MX': props.MXRecords = s.values.map(mxRecord); break;
    case 'TXT': props.TXTRecords = s.values.map((v) => ({ value: txtStrings(v) })); break;
    case 'NS': props.NSRecords = s.values.map((nsdname) => ({ nsdname })); break;
  }
  return { properties: props };
}

type Parsed = ExistingSet & { values: string[]; etag?: string };

function parse(raw: AzureSet): Parsed | null {
  if (typeof raw.name !== 'string' || typeof raw.type !== 'string') return null;
  const type = (raw.type.split('/').pop() ?? '').toUpperCase();
  const props = raw.properties ?? {};
  const md = (props.metadata ?? {}) as Record<string, unknown>;
  const managed = md['managed-by'] === 'podu';
  const idRaw = md['pod-id'];
  const podId = managed && typeof idRaw === 'string' && /^[1-9][0-9]*$/.test(idRaw) ? Number(idRaw) : null;
  return { relativeName: raw.name.toLowerCase(), type, managed, podId, etag: typeof raw.etag === 'string' ? raw.etag : undefined, values: isOurType(type) ? valuesOf(type, props) : [] };
}

/** Refuse up front if any set we would overwrite or delete has no etag to condition on. */
function requireEtags(etags: Map<string, string | undefined>, targets: SetKey[]) {
  for (const t of targets) {
    const k = `${t.type}/${t.relativeName.toLowerCase()}`;
    if (etags.has(k) && !etags.get(k)) throw new DnsError('Azure DNS returned an unexpected response', true);
  }
}

const etagMap = (existing: Parsed[]) => new Map(existing.map((e) => [`${e.type}/${e.relativeName}`, e.etag] as const));

export class AzureDnsProvider implements DnsProvider {
  private token: { value: string; expiresAt: number } | null = null;
  private tokenInflight: Promise<string> | null = null;

  constructor(private readonly config: AzureConfig, private readonly fetchImpl: typeof fetch = fetch) {}

  private get base() {
    const c = this.config;
    return `${ARM}/subscriptions/${c.subscriptionId}/resourceGroups/${c.resourceGroup}/providers/Microsoft.Network/dnsZones/${c.zone}`;
  }

  private async send(label: string, url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new DnsError(`${label} failed: network error`, true);
    }
  }

  private fail(label: string, status: number): never {
    throw new DnsError(`${label} failed with status ${status}`, retryableStatus(status));
  }

  private credentialsRejected(label: string, status: number): never {
    this.token = null;
    console.error(CREDENTIALS_REJECTED);
    throw new DnsError(`${label} failed with status ${status}`, true);
  }

  private async getToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt - REFRESH_MARGIN_MS) return this.token.value;
    this.tokenInflight ??= this.fetchToken().finally(() => { this.tokenInflight = null; });
    return this.tokenInflight;
  }

  private async fetchToken(): Promise<string> {
    const c = this.config;
    const label = 'Azure token request';
    const res = await this.send(label, `https://login.microsoftonline.com/${c.tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: c.clientId,
        client_secret: c.clientSecret,
        scope: 'https://management.azure.com/.default',
      }).toString(),
    });
    if (res.status === 400 || res.status === 401) this.credentialsRejected(label, res.status);
    if (!res.ok) this.fail(label, res.status);
    let data: { access_token?: unknown; expires_in?: unknown };
    try {
      data = await res.json();
    } catch {
      throw new DnsError(`${label} returned an unreadable response`, true);
    }
    if (typeof data.access_token !== 'string' || typeof data.expires_in !== 'number') {
      throw new DnsError(`${label} returned an unexpected response`, true);
    }
    this.token = { value: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
    return data.access_token;
  }

  private async arm(method: 'GET' | 'PUT' | 'DELETE', label: string, url: string, body?: unknown, okStatuses: number[] = [], extra: Record<string, string> = {}): Promise<Response> {
    const token = await this.getToken();
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, ...extra };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await this.send(label, url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 412 && !okStatuses.includes(412)) throw new DnsError('Records changed while saving', true);
    if (res.status === 401 || res.status === 403) this.credentialsRejected(label, res.status);
    if (!res.ok && !okStatuses.includes(res.status)) this.fail(label, res.status);
    return res;
  }

  private async list(): Promise<Parsed[]> {
    const label = 'Azure DNS GET recordsets';
    let url: string | undefined = `${this.base}/recordsets?${API}&$top=1000`;
    const out: Parsed[] = [];
    for (let page = 0; url; page++) {
      if (page >= MAX_PAGES) throw new DnsError(`${label} returned too many pages`, false);
      const res = await this.arm('GET', label, url);
      let data: { value?: unknown; nextLink?: unknown };
      try {
        data = await res.json();
      } catch {
        throw new DnsError(`${label} returned an unreadable response`, true);
      }
      for (const raw of Array.isArray(data.value) ? (data.value as AzureSet[]) : []) {
        const p = parse(raw);
        if (p) out.push(p);
      }
      const next: unknown = data.nextLink;
      if (typeof next === 'string' && next) {
        // The bearer token must never be sent anywhere but ARM.
        if (!next.startsWith(`${ARM}/`)) throw new DnsError(`${label} returned an unexpected nextLink`, false);
        url = next;
      } else url = undefined;
    }
    return out;
  }

  private path(k: SetKey) {
    if (!TYPES.includes(k.type)) throw new DnsError('Unsupported record type', false);
    return `${k.type}/${k.relativeName}`;
  }

  private async mutate(method: 'PUT' | 'DELETE', k: SetKey, etags: Map<string, string | undefined>, body?: unknown) {
    const path = this.path(k);
    if (this.config.dryRun) {
      console.info(`[dns dry-run] ${method} ${path}`);
      return;
    }
    const listed = etags.has(`${k.type}/${k.relativeName.toLowerCase()}`);
    const etag = etags.get(`${k.type}/${k.relativeName.toLowerCase()}`);
    // Optimistic concurrency: create only if absent, overwrite or delete only the version we listed.
    const cond: Record<string, string> = listed ? (etag ? { 'If-Match': etag } : {}) : { 'If-None-Match': '*' };
    const url = `${this.base}/${k.type}/${encodeURIComponent(k.relativeName)}?${API}`;
    await this.arm(method, `Azure DNS ${method} ${path}`, url, body, method === 'DELETE' ? [404] : [], cond);
  }

  async applyPod(podId: number, podName: string, sets: RecordSet[]): Promise<void> {
    assertNotProtected(podName, this.config.zone);
    for (const s of sets) assertNotProtected(s.relativeName, this.config.zone);
    assertInScope(podName, sets);
    const existing = await this.list();
    // All checks happen here, before the first write.
    const plan = planApply(podId, podName, sets, existing, this.config.zone);
    const bodies = plan.puts.map((s) => bodyOf(podId, s));
    const etags = etagMap(existing);
    requireEtags(etags, [...plan.deletes, ...plan.puts]);
    for (const d of plan.deletes) await this.mutate('DELETE', d, etags);
    for (const [i, s] of plan.puts.entries()) await this.mutate('PUT', s, etags, bodies[i]);
    this.dryRunNotApplied(plan.deletes.length + plan.puts.length);
  }

  // A dry run only logs. It must not report success, or the pod would turn active with no DNS behind it.
  private dryRunNotApplied(writes: number) {
    if (this.config.dryRun && writes > 0) throw new DnsError(DRY_RUN, true);
  }

  async deletePod(podId: number): Promise<void> {
    const existing = await this.list();
    const etags = etagMap(existing);
    const deletes = planDelete(podId, existing, this.config.zone);
    requireEtags(etags, deletes);
    for (const d of deletes) await this.mutate('DELETE', d, etags);
    this.dryRunNotApplied(deletes.length);
  }

  async listManaged(): Promise<ManagedSet[]> {
    const all = await this.list();
    return all
      .flatMap((s) => (s.managed && s.podId !== null && isOurType(s.type) ? [{ relativeName: s.relativeName, type: s.type, values: s.values, podId: s.podId }] : []));
  }

  /** One TXT set by name with its etag and tag, or null when it does not exist. */
  private async getTxtSet(label: string): Promise<{ etag?: string; tag: unknown; values: string[] } | null> {
    const name = `Azure DNS GET TXT/${label}`;
    const res = await this.arm('GET', name, `${this.base}/TXT/${encodeURIComponent(label)}?${API}`, undefined, [404]);
    if (res.status === 404) return null;
    let raw: AzureSet;
    try {
      raw = await res.json();
    } catch {
      throw new DnsError(`${name} returned an unreadable response`, true);
    }
    const props = raw?.properties ?? {};
    const md = (props.metadata ?? {}) as Record<string, unknown>;
    return { etag: typeof raw?.etag === 'string' ? raw.etag : undefined, tag: md['managed-by'], values: valuesOf('TXT', props) };
  }

  /**
   * The whole shared set is Podu's (tag `managed-by=podu-shared`): it is rewritten to exactly the wanted values with
   * If-Match on the listed etag (If-None-Match * when absent) and re-read on a 412, at most SHARED_RETRIES more times.
   * A set at that name without the tag is hand-made: refused for good, never overwritten or deleted. An empty wanted
   * list deletes the tagged set.
   */
  async applyShared(label: string, values: SharedValue[], stillMine: SharedFence): Promise<void> {
    assertSharedLabel(label);
    if (values.some((v) => typeof v.value !== 'string' || v.value.trim() === '')) throw new DnsError('Invalid record set', false);
    const wanted = [...new Set(values.map((v) => v.value))].sort();
    const path = `TXT/${label}`;
    const url = `${this.base}/TXT/${encodeURIComponent(label)}?${API}`;
    for (let attempt = 0; ; attempt++) {
      const current = await this.getTxtSet(label);
      if (current && current.tag !== SHARED_TAG) {
        console.error('Shared verification name holds a record set Podu does not manage: not written');
        throw new DnsError('Name is held by a record Podu does not manage', false);
      }
      if (current && !current.etag) throw new DnsError('Azure DNS returned an unexpected response', true);
      const now = current ? [...current.values].sort() : [];
      if (now.length === wanted.length && now.every((v, i) => v === wanted[i])) return;
      const method = wanted.length ? 'PUT' : 'DELETE';
      if (this.config.dryRun) {
        console.info(`[dns dry-run] ${method} ${path}`);
        throw new DnsError(DRY_RUN, true);
      }
      const cond: Record<string, string> = current ? { 'If-Match': current.etag! } : { 'If-None-Match': '*' };
      const body = wanted.length
        ? { properties: { TTL, metadata: { 'managed-by': SHARED_TAG }, TXTRecords: wanted.map((v) => ({ value: txtStrings(v) })) } }
        : undefined;
      // Fenced right before each write, retries included: a writer whose lease ran out writes nothing.
      assertFence(stillMine);
      const res = await this.arm(method, `Azure DNS ${method} ${path}`, url, body, method === 'DELETE' ? [404, 412] : [412], cond);
      if (res.status !== 412) return;
      if (attempt >= SHARED_RETRIES) throw new DnsError('Records changed while saving', true);
    }
  }
}
