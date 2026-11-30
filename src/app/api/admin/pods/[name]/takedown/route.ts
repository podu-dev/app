import { adminAction, adminOnlyMethod, routeName, takedownBody } from '@/lib/admin/route';
import { takedown } from '@/lib/admin/moderation';

export const maxDuration = 60;

export const POST = adminAction(takedownBody, async (deps, admin, body, { name }: { name: string }) => {
  const podName = routeName(name);
  return podName === null ? null : takedown(deps, admin, { podName, note: body.note, ban: body.ban === true });
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
