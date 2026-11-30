import { adminAction, adminOnlyMethod, limitBody, routeId } from '@/lib/admin/route';
import { setPodLimit } from '@/lib/pods/limits';

export const POST = adminAction(limitBody, async (deps, admin, body, { id }: { id: string }) => {
  const userId = routeId(id);
  return userId === null ? null : setPodLimit(deps, admin, userId, body.limit, body.reason);
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
