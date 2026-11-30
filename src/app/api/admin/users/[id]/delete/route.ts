import { adminAction, adminOnlyMethod, requiredNoteBody, routeId } from '@/lib/admin/route';
import { deleteUserData } from '@/lib/admin/users';

export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { id }: { id: string }) => {
  const userId = routeId(id);
  return userId === null ? null : deleteUserData(deps, admin, userId, body.note);
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
