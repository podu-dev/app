import { adminAction, adminOnlyMethod, requiredNoteBody, routeId } from '@/lib/admin/route';
import { rejectNameRequest } from '@/lib/admin/requests';

/** Reject a name request with a reason. */
export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { id }: { id: string }) => {
  const reqId = routeId(id);
  return reqId === null ? null : rejectNameRequest(deps, admin, reqId, body.note);
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
