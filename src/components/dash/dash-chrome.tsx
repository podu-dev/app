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
  /** Admins only (null for everyone else). */
  flags: AdminFlags | null;
  children: React.ReactNode;
};

/**
 * The signed-in chrome: the dark sidebar beside the page on wide screens, the page itself in a rounded panel (the
 * shell) with the sticky breadcrumb bar on top and the page in main#main (the skip link's target). On phones (below
 * 820 px) the sidebar is a dark band above the page and the shell is the plain page. The announcement bar comes from
 * the (dash) layout, above it all.
 */
export function DashChrome({ viewer, counts, guidesUrl, flags, children }: Props) {
  return (
    <CrumbProvider>
      {/* The saved sidebar size, applied before paint (see side-toggle.tsx). */}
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
