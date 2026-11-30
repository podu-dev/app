import { adminAction, adminOnlyMethod, requiredNoteBody, routeId } from '@/lib/admin/route';
import { rejectMxRequest } from '@/lib/admin/mx-requests';

export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { id }: { id: string }) => {
  const reqId = routeId(id);
  return reqId === null ? null : rejectMxRequest(deps, admin, reqId, body.note);
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
