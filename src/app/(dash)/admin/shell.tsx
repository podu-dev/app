import type { Metadata } from 'next';
import { sessionUser } from '@/lib/api/http';
import { isAdminUser } from '@/lib/admin/guard';
import { getDeps } from '@/lib/deps';
import { cleanSearch } from '@/lib/text';

/** What a non-admin's 404 for an admin page carries: the same title as any other 404 (src/app/not-found.tsx). */
export const NOT_FOUND_METADATA: Metadata = { title: 'Page not found', robots: { index: false, follow: false } };

/**
 * An admin page's metadata: "Admin: <title>" for an admin only. Anyone else gets the 404 page, and its <title> must not
 * name the admin page, so they get the 404's metadata. Admin pages are never indexed and have no canonical URL.
 */
export async function adminMetaFor(title: string): Promise<Metadata> {
  const user = await sessionUser();
  if (!(await isAdminUser(getDeps(), user))) return NOT_FOUND_METADATA;
  return { title: `Admin: ${title}`, robots: { index: false, follow: false }, alternates: { canonical: null } };
}

/** `export const generateMetadata = adminMetadata('Pods')` on every admin page. */
export const adminMetadata = (title: string) => () => adminMetaFor(title);

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;
/** The first value of a query parameter, without control characters, trimmed and capped at 100. */
export const param = (sp: Record<string, string | string[] | undefined>, key: string): string => {
  const v = sp[key];
  return cleanSearch(Array.isArray(v) ? v[0] : v);
};

/** A query string from the non-empty values. */
export const query = (path: string, values: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== '') q.set(k, String(v));
  const t = q.toString();
  return t ? `${path}?${t}` : path;
};
