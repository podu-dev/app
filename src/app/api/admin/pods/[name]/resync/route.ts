import { adminAction, adminOnlyMethod, emptyBody, routeName } from '@/lib/admin/route';
import { resyncPod } from '@/lib/admin/pods';

export const maxDuration = 60;

export const POST = adminAction(emptyBody, async (deps, admin, _body, { name }: { name: string }) => {
  const podName = routeName(name);
  return podName === null ? null : resyncPod(deps, admin, podName);
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
