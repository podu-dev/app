import { adminAction, adminOnlyMethod, routeId, takedownBody } from '@/lib/admin/route';
import { takedown } from '@/lib/admin/moderation';

export const maxDuration = 60;

export const POST = adminAction(takedownBody, async (deps, admin, body, { id }: { id: string }) => {
  const reportId = routeId(id);
  return reportId === null ? null : takedown(deps, admin, { reportId, note: body.note, ban: body.ban === true });
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
