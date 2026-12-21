'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { crumbsFor } from './crumbs';
import { isWithin } from './nav';
import { useCrumbOverride } from './page-crumb';
import s from './dash.module.css';

/**
 * The breadcrumb trail at the top of the page: links, then the current page with aria-current.
 * Admin paths get Admin crumbs only for admins; anyone else is on a 404 there and sees no Admin link.
 */
export function Breadcrumbs({ admin = false }: { admin?: boolean }) {
  const pathname = usePathname() ?? '';
  const override = useCrumbOverride(pathname);
  const trail = !admin && isWithin(pathname, '/admin') ? [{ label: 'Page not found' }] : crumbsFor(pathname);
  if (override) trail[trail.length - 1] = { label: override };
  return (
    <nav aria-label="Breadcrumb" className={s.crumbs} data-depth={trail.length}>
      <ol className={s.crumbList}>
        {trail.map((c, i) => (
          <li key={`${i}-${c.label}`} className={s.crumb}>
            {i > 0 && (
              <span className={s.sep} aria-hidden="true">
                /
              </span>
            )}
            {c.href ? (
              <Link href={c.href} className={s.crumbLink}>
                {c.label}
              </Link>
            ) : (
              <span aria-current="page" className={s.crumbHere}>
                {c.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
