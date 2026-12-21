import type { DashCounts } from '@/lib/dash/counts';
import { signOutAction } from '@/lib/auth/sign-out';
import { CrumbBar, type AdminFlags } from './crumb-bar';
import type { DashViewer } from './nav';
import { SIDE_BOOT } from './side-toggle';
import { CrumbProvider } from './page-crumb';
import { Sidebar } from './sidebar';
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
      <script dangerouslySetInnerHTML={{ __html: SIDE_BOOT }} />
      <div className={s.frame}>
        <Sidebar viewer={viewer} counts={counts} guidesUrl={guidesUrl} signOutAction={signOutAction} />
        <div className={s.shell}>
          <CrumbBar admin={viewer.admin} flags={flags} />
          <main id="main" className={s.main}>
            {children}
          </main>
        </div>
      </div>
    </CrumbProvider>
  );
}
