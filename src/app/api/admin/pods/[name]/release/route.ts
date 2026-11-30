import { adminAction, adminOnlyMethod, requiredNoteBody, routeName } from '@/lib/admin/route';
import { releasePod } from '@/lib/admin/pods';

export const maxDuration = 60;

export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { name }: { name: string }) => {
  const podName = routeName(name);
  return podName === null ? null : releasePod(deps, admin, podName, body.note);
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
