import { adminAction, adminOnlyMethod, requiredNoteBody, routeName } from '@/lib/admin/route';
import { removeOverride } from '@/lib/admin/reserved';

export const POST = adminAction(requiredNoteBody, async (deps, admin, body, { name }: { name: string }) => {
  const n = routeName(name);
  return n === null ? null : removeOverride(deps, admin, n, body.note);
});

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
