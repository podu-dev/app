import { adminAction, adminOnlyMethod, requiredNoteBody, routeName } from '@/lib/admin/route';
import { removeOverride } from '@/lib/admin/reserved';

/** Remove an owner override (reason required, kept in the audit row). */
export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { name }: { name: string }) => {
  const n = routeName(name);
  return n === null ? null : removeOverride(deps, admin, n, body.note);
});

// Every other method: 404 for non-admins (the route isn't advertised), 405 for an admin.
export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
