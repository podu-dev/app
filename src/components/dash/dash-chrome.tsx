import Link from 'next/link';
import { Wordmark } from '@/components/wordmark';
import type { DashCounts } from '@/lib/dash/counts';
import { signOutAction } from '@/lib/auth/sign-out';
import { AccountMenu } from './account-menu';
import { AdminStrip } from './admin-strip';
import { CrumbBar, type AdminFlags } from './crumb-bar';
import type { DashViewer } from './nav';
import { CrumbProvider } from './page-crumb';
import { Sidebar } from './sidebar';
import { TabBar } from './tab-bar';
import s from './dash.module.css';

type Props = {
  viewer: DashViewer;
  counts: DashCounts | null;
  guidesUrl: string;
  flags: AdminFlags | null;
  children: React.ReactNode;
};

export function DashChrome({ viewer, counts, guidesUrl, flags, children }: Props) {
  return (
    <CrumbProvider>
      <div className={s.frame}>
        <Sidebar viewer={viewer} counts={counts} guidesUrl={guidesUrl} signOutAction={signOutAction} />
        <header className={s.phoneHeader}>
          <Link href="/pods" aria-label="Podu, go to My Pods" className={s.logo}>
            <Wordmark tone="ink" width={72} />
          </Link>
          <AccountMenu viewer={viewer} guidesUrl={guidesUrl} signOutAction={signOutAction} variant="phone" />
        </header>
        <div className={s.column}>
          <CrumbBar admin={viewer.admin} flags={flags} />
          {viewer.admin && <AdminStrip counts={counts} />}
          <main id="main" className={s.main}>
            {children}
          </main>
        </div>
      </div>
      <TabBar />
    </CrumbProvider>
  );
}
