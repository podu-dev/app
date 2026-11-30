import { notFound, redirect } from 'next/navigation';
import { sessionUser } from '@/lib/api/http';
import { signinPath } from '@/lib/auth/callback-url';
import { isAdminUser } from '@/lib/admin/guard';
import { getDeps } from '@/lib/deps';
import type { SignedInUser } from '@/lib/pods/service';

export type SearchParams = Record<string, string | string[] | undefined>;

export function pathWithQuery(pathname: string, params: SearchParams = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) q.append(k, one);
  }
  const s = q.toString();
  return s ? `${pathname}?${s}` : pathname;
}

export async function requireUser(path: string): Promise<SignedInUser> {
  const user = await sessionUser();
  if (!user) redirect(signinPath(path));
  return user;
}

export async function requireAdminPage(path: string): Promise<SignedInUser> {
  const user = await requireUser(path);
  if (!(await isAdminUser(getDeps(), user))) notFound();
  return user;
}
