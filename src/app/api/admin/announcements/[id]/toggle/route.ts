import { adminAction, adminOnlyMethod, routeId } from '@/lib/admin/route';
import { toggleBody } from '@/lib/announcements/admin-api';
import { setAnnouncementEnabled } from '@/lib/announcements/store';

export const POST = adminAction(toggleBody, async (deps, admin, body, { id }: { id: string }) => {
  const n = routeId(id);
  return n === null ? null : setAnnouncementEnabled(deps, admin, n, body.enabled);
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
