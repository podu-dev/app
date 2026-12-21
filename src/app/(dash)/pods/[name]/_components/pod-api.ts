import { HTTPS_PROBLEMS, type HttpsProblem } from '@/lib/net/reach';
import type { DkimCnameItem, MxItem, TargetHost, TxtItem } from './pod-view';

/**
 * A pointing PATCH body. `txt` and `dkimCname` are full lists (PATCH replaces them, and an omitted list means none).
 * `mx` is left out to keep the pod's approved MX records; `[]` removes them, with SPF, DMARC and DKIM. New MX records
 * come only through an email request (requestMx).
 */
export type PointBody = { host: TargetHost; target: string; txt: TxtItem[]; dkimCname?: DkimCnameItem[]; mx?: [] };
/** The PATCH body: a pointing edit, or a reserved pod's TXT list alone (no host and target: it stays reserved). */
export type PatchBody = PointBody | { txt: TxtItem[] };

export type ApiResult = { ok: true; status: number } | { ok: false; error: string };

const GENERIC = 'Something went wrong. Please try again.';

/** Calls a pod, request or admin route. A failure carries the API's own message, or a plain retry message when there is none. */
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

/** POST a host's verification value for the pod's shared set (`_vercel.podu.dev`): 201 in DNS, 202 on its way. */
export const addSharedTxt = (name: string, preset: string, value: string) =>
  call(`${podUrl(name)}/shared-txt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ preset, value }) });

/** DELETE one of the pod's shared verification values: 200 removed, 202 on its way. */
export const removeSharedTxt = (name: string, id: number) => call(`${podUrl(name)}/shared-txt/${encodeURIComponent(String(id))}`, { method: 'DELETE' });

/** The POST /api/ns-requests body: nameservers already normalised (lower case, no trailing dot). */
export type NsRequestBody = { podName: string; nameservers: string[]; reason: string };

export const requestNameservers = (body: NsRequestBody) =>
  call('/api/ns-requests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** The POST /api/mx-requests body: mail server hosts already normalised (lower case, no trailing dot). */
export type MxRequestBody = { podName: string; mailServers: MxItem[]; provider: string; reason: string };

export const requestMx = (body: MxRequestBody) =>
  call('/api/mx-requests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** POST Check now: a DoH resolve and an HTTPS request to the pod, nothing stored. `httpsProblem`: why HTTPS failed, or null. */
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
