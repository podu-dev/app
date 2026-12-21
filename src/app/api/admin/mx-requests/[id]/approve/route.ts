import { adminAction, adminOnlyMethod, noteBody, routeId } from '@/lib/admin/route';
import { approveMxRequest } from '@/lib/admin/mx-requests';

export const maxDuration = 60;

/** Approve an email (MX) request: the pod's "@" MX records become the requested ones, applied through the provider. */
export const POST = adminAction(noteBody, async (deps, admin, body, { id }: { id: string }) => {
  const reqId = routeId(id);
  return reqId === null ? null : approveMxRequest(deps, admin, reqId, body.note ?? '');
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
