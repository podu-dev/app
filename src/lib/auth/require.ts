import { notFound, redirect } from 'next/navigation';
import { sessionUser } from '@/lib/api/http';
import { signinPath } from '@/lib/auth/callback-url';
import { isAdminUser } from '@/lib/admin/guard';
import { getDeps } from '@/lib/deps';
import type { SignedInUser } from '@/lib/pods/service';

/**
 * The server-side gate for dashboard pages (the middleware's cookie check is only a fast path, never the gate).
 * `path` is the page's own path and query: after sign-in the user comes back to exactly that page.
 */

export type SearchParams = Record<string, string | string[] | undefined>;

/** `pathname` with the query rebuilt from a page's searchParams (repeated keys kept, in order). */
export function pathWithQuery(pathname: string, params: SearchParams = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) q.append(k, one);
  }
  const s = q.toString();
  return s ? `${pathname}?${s}` : pathname;
}

/** The signed-in user; signed out → 307 to /signin?callbackUrl=<path>. */
export async function requireUser(path: string): Promise<SignedInUser> {
  const user = await sessionUser();
  if (!user) redirect(signinPath(path));
  return user;
}

/**
 * The signed-in admin: the full check of requireAdmin (src/lib/admin/guard.ts: the session's sign-in account, a live
 * admin session for that account, and its admins row). Signed out → sign-in; signed in without all of that → 404, so
 * the area isn't advertised.
 */
export async function requireAdminPage(path: string): Promise<SignedInUser> {
  const user = await requireUser(path);
  if (!(await isAdminUser(getDeps(), user))) notFound();
  return user;
}
