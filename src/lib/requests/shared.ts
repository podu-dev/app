import { auditLog } from '@/db/schema';
import type { Db } from '@/db/client';
import { REQUEST_REASON_MAX as REASON_MAX, REQUEST_REASON_MIN as REASON_MIN } from './constants';
import { cleanText } from '@/lib/text';
import { TAKEN_DOWN, type Deps, type ServiceError, type SessionUser } from '@/lib/pods/service';

export const DECIDED_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

export type RequestStatus = 'open' | 'approved' | 'rejected';
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const clockOf = (d: Pick<Deps, 'now'>) => (d.now ?? (() => new Date()))();
export const err = (status: ServiceError['status'], error: string): ServiceError => ({ ok: false, status, error });
export const decidedSince = (now: Date) => new Date(now.getTime() - DECIDED_WINDOW_DAYS * DAY_MS);

export function checkReason(raw: string): { reason: string } | ServiceError {
  const reason = cleanText(raw);
  return reason.length < REASON_MIN || reason.length > REASON_MAX ? err(400, `Tell us why in ${REASON_MIN} to ${REASON_MAX} characters.`) : { reason };
}

export function auditRequest(tx: Tx, now: Date, u: SessionUser, action: 'ns_request' | 'name_request' | 'mx_request', podName: string, after: unknown) {
  return tx.insert(auditLog).values({ userId: u.id, actor: '@' + u.login, action, podName, before: null, after, createdAt: now });
}

export const iso = (d: Date | null) => (d ? d.toISOString() : null);

export const POD_NOT_FOUND = err(404, 'Pod not found.');
export const OPEN_EXISTS = err(409, 'This pod already has an open request.');

export function podProblem(p: { userId: number; status: string } | undefined, user: SessionUser): ServiceError | null {
  if (!p || p.userId !== user.id) return POD_NOT_FOUND;
  if (p.status === 'suspended') return err(403, TAKEN_DOWN);
  if (p.status === 'deleting') return err(409, 'This pod is being deleted.');
  return null;
}
