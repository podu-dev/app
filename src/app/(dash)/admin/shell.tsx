import type { Metadata } from 'next';
import { sessionUser } from '@/lib/api/http';
import { isAdminUser } from '@/lib/admin/guard';
import { getDeps } from '@/lib/deps';
import { cleanSearch } from '@/lib/text';

export const NOT_FOUND_METADATA: Metadata = { title: 'Page not found', robots: { index: false, follow: false } };

export async function adminMetaFor(title: string): Promise<Metadata> {
  const user = await sessionUser();
  if (!(await isAdminUser(getDeps(), user))) return NOT_FOUND_METADATA;
  return { title: `Admin: ${title}`, robots: { index: false, follow: false }, alternates: { canonical: null } };
}

export const adminMetadata = (title: string) => () => adminMetaFor(title);

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;
export const param = (sp: Record<string, string | string[] | undefined>, key: string): string => {
  const v = sp[key];
  return cleanSearch(Array.isArray(v) ? v[0] : v);
};

export const query = (path: string, values: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== '') q.set(k, String(v));
  const t = q.toString();
  return t ? `${path}?${t}` : path;
};
