import { adminAction, adminOnlyMethod, routeId } from '@/lib/admin/route';
import { toggleBody } from '@/lib/announcements/admin-api';
import { setAnnouncementEnabled } from '@/lib/announcements/store';

/** The list's on/off switch: { enabled: boolean }. Audited only when it changes something. */
export const POST = adminAction(toggleBody, async (deps, admin, body, { id }: { id: string }) => {
  const n = routeId(id);
  return n === null ? null : setAnnouncementEnabled(deps, admin, n, body.enabled);
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
