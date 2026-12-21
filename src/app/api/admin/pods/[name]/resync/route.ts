import { adminAction, adminOnlyMethod, emptyBody, routeName } from '@/lib/admin/route';
import { resyncPod } from '@/lib/admin/pods';

export const maxDuration = 60;

/** Re-apply a live, pending or broken pod's DNS records. */
export const POST = adminAction(emptyBody, async (deps, admin, _body, { name }: { name: string }) => {
  const podName = routeName(name);
  return podName === null ? null : resyncPod(deps, admin, podName);
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
