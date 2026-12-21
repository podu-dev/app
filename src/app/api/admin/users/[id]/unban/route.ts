import { adminAction, adminOnlyMethod, requiredNoteBody, routeId } from '@/lib/admin/route';
import { unbanUser } from '@/lib/admin/moderation';

/** Lift a ban (reason required). Pods stay suspended until each is restored or released. */
export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { id }: { id: string }) => {
  const userId = routeId(id);
  return userId === null ? null : unbanUser(deps, admin, userId, body.note);
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
