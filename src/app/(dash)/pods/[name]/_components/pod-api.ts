import { HTTPS_PROBLEMS, type HttpsProblem } from '@/lib/net/reach';
import type { DkimCnameItem, MxItem, TargetHost, TxtItem } from './pod-view';

export type PointBody = { host: TargetHost; target: string; txt: TxtItem[]; dkimCname?: DkimCnameItem[]; mx?: [] };
export type PatchBody = PointBody | { txt: TxtItem[] };

export type ApiResult = { ok: true; status: number } | { ok: false; error: string };

const GENERIC = 'Something went wrong. Please try again.';

export async function call(url: string, init: RequestInit): Promise<ApiResult> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return { ok: false, error: GENERIC };
  }
  if (res.ok) return { ok: true, status: res.status };
  const body: unknown = await res.json().catch(() => null);
  const error = (body as { error?: unknown } | null)?.error;
  return { ok: false, error: typeof error === 'string' && error ? error : GENERIC };
}

const podUrl = (name: string) => `/api/pods/${encodeURIComponent(name)}`;

export const patchPod = (name: string, body: PatchBody) =>
  call(podUrl(name), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const deletePod = (name: string) => call(podUrl(name), { method: 'DELETE' });

export const addSharedTxt = (name: string, preset: string, value: string) =>
  call(`${podUrl(name)}/shared-txt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ preset, value }) });

export const removeSharedTxt = (name: string, id: number) => call(`${podUrl(name)}/shared-txt/${encodeURIComponent(String(id))}`, { method: 'DELETE' });

export type NsRequestBody = { podName: string; nameservers: string[]; reason: string };

export const requestNameservers = (body: NsRequestBody) =>
  call('/api/ns-requests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export type MxRequestBody = { podName: string; mailServers: MxItem[]; provider: string; reason: string };

export const requestMx = (body: MxRequestBody) =>
  call('/api/mx-requests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export type CheckResult = { resolves: boolean; reaches: boolean | null; https: boolean | null; httpsProblem: HttpsProblem | null; at: string };
const httpsProblem = (v: unknown): HttpsProblem | null => (HTTPS_PROBLEMS as readonly unknown[]).includes(v) ? (v as HttpsProblem) : null;
export async function checkPod(name: string): Promise<{ ok: true; result: CheckResult } | { ok: false; error: string }> {
  let res: Response;
  try {
    res = await fetch(`${podUrl(name)}/check`, { method: 'POST' });
  } catch {
    return { ok: false, error: GENERIC };
  }
  const body: unknown = await res.json().catch(() => null);
  const b = (body ?? {}) as Partial<CheckResult> & { error?: unknown };
  if (res.ok && typeof b.resolves === 'boolean' && typeof b.at === 'string') {
    return { ok: true, result: { resolves: b.resolves, reaches: b.reaches ?? null, https: b.https ?? null, httpsProblem: httpsProblem(b.httpsProblem), at: b.at } };
  }
  return { ok: false, error: typeof b.error === 'string' && b.error ? b.error : GENERIC };
}
