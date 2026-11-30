import { adminAction, adminOnlyMethod, emptyBody, routeId } from '@/lib/admin/route';
import { announcementBody, formRefusal } from '@/lib/announcements/admin-api';
import { deleteAnnouncement, updateAnnouncement } from '@/lib/announcements/store';

type Params = { id: string };

export const PATCH = adminAction(announcementBody, async (deps, admin, body, { id }: Params) => {
  const n = routeId(id);
  if (n === null) return null;
  return formRefusal(body) ?? updateAnnouncement(deps, admin, n, body);
});

export const DELETE = adminAction(emptyBody, async (deps, admin, _body, { id }: Params) => {
  const n = routeId(id);
  return n === null ? null : deleteAnnouncement(deps, admin, n);
});

export const GET = adminOnlyMethod;
export const POST = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
