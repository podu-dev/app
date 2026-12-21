import { adminAction, adminOnlyMethod, requiredNoteBody, routeName } from '@/lib/admin/route';
import { restorePod } from '@/lib/admin/pods';

export const maxDuration = 60;

/** Restore a taken-down pod (reason required): pending, then its DNS re-applied. */
export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { name }: { name: string }) => {
  const podName = routeName(name);
  return podName === null ? null : restorePod(deps, admin, podName, body.note);
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
