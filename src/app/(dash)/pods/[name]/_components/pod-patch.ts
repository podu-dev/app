import { buildEditRecords, buildUnpointedRecords, DUPLICATE_VALUE, type PodRecords } from '@/lib/pods/records';
import type { MyTxtRow } from '@/lib/pods/txt-presets';
import type { PatchBody } from './pod-api';
import { currentEdit, currentMx, currentTarget, isTargetHost, type TargetHost, type TxtItem } from './pod-view';

/** The pod fields a TXT change needs. */
export type PatchPod = { name: string; host: string | null; records: PodRecords; txt: MyTxtRow[] };

export { DUPLICATE_VALUE };
export const NS_NO_TXT = 'A pod on its own nameservers has no other records here. Add TXT records at your DNS provider.';

/** Where a pointed pod points now ({host, target}), or null while reserved or on its own nameservers. */
export function pointingOf(pod: Pick<PatchPod, 'host' | 'records'>): { host: TargetHost; target: string } | null {
  return isTargetHost(pod.host) ? { host: pod.host, target: currentTarget(pod.records) } : null;
}

/** The same TXT entry: preset, DKIM selector, a custom record's name and the value. */
export const sameEntry = (a: TxtItem, b: TxtItem) =>
  a.preset === b.preset && (a.selector ?? '') === (b.selector ?? '') && (a.name ?? '') === (b.name ?? '') && a.value === b.value;

/**
 * The PATCH body that gives the pod this TXT list, checked first with the API's own rules and messages. PATCH replaces
 * the lists, so the pod's DKIM CNAMEs go along unchanged and MX is left out (kept). A reserved pod sends the list alone
 * and stays reserved. Two identical entries are refused here (the API would merge them silently).
 */
export function txtBody(pod: PatchPod & { status?: string }, login: string, txt: TxtItem[]): { ok: true; body: PatchBody } | { ok: false; error: string } {
  if (txt.some((t, i) => txt.findIndex((u) => sameEntry(t, u)) !== i)) return { ok: false, error: DUPLICATE_VALUE };
  const ctx = { login, podName: pod.name };
  const pointing = pointingOf(pod);
  if (pointing) {
    const { dkimCname } = currentEdit(pod);
    const body = { ...pointing, txt, ...(dkimCname?.length ? { dkimCname } : {}) };
    const checked = buildEditRecords(body, currentMx(pod.records), ctx, pod.records);
    return checked.ok ? { ok: true, body } : checked;
  }
  if (pod.host !== null) return { ok: false, error: NS_NO_TXT };
  const checked = buildUnpointedRecords({ txt }, ctx);
  return checked.ok ? { ok: true, body: { txt } } : checked;
}
