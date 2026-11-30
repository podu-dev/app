'use client';

import { usePathname } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { Breadcrumbs } from './breadcrumbs';
import { isWithin } from './nav';
import s from './dash.module.css';
import { EARLY_ACCESS_BADGE } from '@/lib/launch';

export type AdminFlags = { dnsDryRun: boolean; prelaunch: boolean };

export function CrumbBar({ admin, flags }: { admin: boolean; flags: AdminFlags | null }) {
  const pathname = usePathname() ?? '';
  const showFlags = admin && flags && isWithin(pathname, '/admin') && (flags.dnsDryRun || flags.prelaunch);
  return (
    <div className={s.bar}>
      <Breadcrumbs admin={admin} />
      {showFlags && (
        <section className={s.flags} aria-label="Admin status">
          {flags.dnsDryRun && <Badge tone="outline">DNS dry-run on</Badge>}
          {flags.prelaunch && <Badge tone="outline">{EARLY_ACCESS_BADGE}</Badge>}
        </section>
      )}
    </div>
  );
}
