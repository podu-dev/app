import { clockOf, err } from '@/lib/admin/common';
import { adminAction, adminOnlyMethod, emptyBody } from '@/lib/admin/route';
import { disconnectMailbox } from '@/lib/mail/connection';

export const dynamic = 'force-dynamic';

/**
 * Admin › Email › Disconnect: drops the stored tokens (mail stops until connected again); audit `mail_disconnect`.
 * Needs no key or Graph settings, so stale sealed tokens can always be cleared. 409 when nothing is connected.
 */
export const POST = adminAction<typeof emptyBody, Record<string, never>>(emptyBody, async (deps, admin) => {
  return (await disconnectMailbox(deps.db, admin, clockOf(deps))) ? { ok: true } : err(409, 'Mail is not connected.');
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
