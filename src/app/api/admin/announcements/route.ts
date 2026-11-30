import { adminAction, adminOnlyMethod } from '@/lib/admin/route';
import { announcementBody, formRefusal } from '@/lib/announcements/admin-api';
import { createAnnouncement } from '@/lib/announcements/store';

export const POST = adminAction<typeof announcementBody, Record<string, never>>(announcementBody, async (deps, admin, body) => formRefusal(body) ?? createAnnouncement(deps, admin, body));

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
