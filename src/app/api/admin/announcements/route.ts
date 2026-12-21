import { adminAction, adminOnlyMethod } from '@/lib/admin/route';
import { announcementBody, formRefusal } from '@/lib/announcements/admin-api';
import { createAnnouncement } from '@/lib/announcements/store';

/** A new announcement from the admin form: 400 with a message per field when the form is wrong. */
export const POST = adminAction<typeof announcementBody, Record<string, never>>(announcementBody, async (deps, admin, body) => formRefusal(body) ?? createAnnouncement(deps, admin, body));

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
