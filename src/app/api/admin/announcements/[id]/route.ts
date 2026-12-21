import { adminAction, adminOnlyMethod, emptyBody, routeId } from '@/lib/admin/route';
import { announcementBody, formRefusal } from '@/lib/announcements/admin-api';
import { deleteAnnouncement, updateAnnouncement } from '@/lib/announcements/store';

type Params = { id: string };

/** A full edit from the admin form: 400 with a message per field when the form is wrong, 404 for an unknown id. */
export const PATCH = adminAction(announcementBody, async (deps, admin, body, { id }: Params) => {
  const n = routeId(id);
  if (n === null) return null;
  return formRefusal(body) ?? updateAnnouncement(deps, admin, n, body);
});

/** Deletes the announcement (the audit row keeps what it said). The body is an empty JSON object. */
export const DELETE = adminAction(emptyBody, async (deps, admin, _body, { id }: Params) => {
  const n = routeId(id);
  return n === null ? null : deleteAnnouncement(deps, admin, n);
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const POST = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
