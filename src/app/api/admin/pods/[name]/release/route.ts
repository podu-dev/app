import { adminAction, adminOnlyMethod, requiredNoteBody, routeName } from '@/lib/admin/route';
import { releasePod } from '@/lib/admin/pods';

export const maxDuration = 60;

/** Release a taken-down pod (reason required): DNS removed, row deleted, the name is free again. */
export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { name }: { name: string }) => {
  const podName = routeName(name);
  return podName === null ? null : releasePod(deps, admin, podName, body.note);
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
