import { adminAction, adminOnlyMethod, noteBody, routeId } from '@/lib/admin/route';
import { approveNameRequest } from '@/lib/admin/requests';

export const maxDuration = 60;

export const POST = adminAction(noteBody, async (deps, admin, body, { id }: { id: string }) => {
  const reqId = routeId(id);
  return reqId === null ? null : approveNameRequest(deps, admin, reqId, body.note ?? '');
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
