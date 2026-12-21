import { adminAction, adminOnlyMethod, noteBody, routeId } from '@/lib/admin/route';
import { approveNameRequest } from '@/lib/admin/requests';

export const maxDuration = 60;

/** Approve a name request: a reserved pod is created for the requester (limit, ban and age re-checked; no DNS). */
export const POST = adminAction(noteBody, async (deps, admin, body, { id }: { id: string }) => {
  const reqId = routeId(id);
  return reqId === null ? null : approveNameRequest(deps, admin, reqId, body.note ?? '');
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
