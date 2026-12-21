import { adminAction, adminOnlyMethod, requiredNoteBody, routeId } from '@/lib/admin/route';
import { dismissReport } from '@/lib/admin/moderation';

// Room for one Podu Desk delivery try after the commit (5 s timeout, capped; never fails the request).
export const maxDuration = 30;

/** Close a report without action (note required). */
export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { id }: { id: string }) => {
  const reportId = routeId(id);
  return reportId === null ? null : dismissReport(deps, admin, reportId, body.note);
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
