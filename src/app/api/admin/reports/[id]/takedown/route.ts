import { adminAction, adminOnlyMethod, routeId, takedownBody } from '@/lib/admin/route';
import { takedown } from '@/lib/admin/moderation';

// DNS removal (one call per pod; a ban can cover several) after the commit.
export const maxDuration = 60;

/** Take down the reported pod; with `ban` also ban its owner and suspend all their pods. */
export const POST = adminAction(takedownBody, async (deps, admin, body, { id }: { id: string }) => {
  const reportId = routeId(id);
  return reportId === null ? null : takedown(deps, admin, { reportId, note: body.note, ban: body.ban === true });
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
