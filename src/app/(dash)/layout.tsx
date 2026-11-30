import { Announcements } from '@/components/announcements/announcements';
import { DashChrome } from '@/components/dash/dash-chrome';
import { SlimChrome } from '@/components/slim-chrome';
import { pageAnnouncements } from '@/lib/announcements/page';
import { isAdminUser } from '@/lib/admin/guard';
import { signInLogin } from '@/lib/account/sign-ins';
import { sessionUser } from '@/lib/api/http';
import { countsOrNull, dashCounts } from '@/lib/dash/counts';
import { getDeps } from '@/lib/deps';
import { isPrelaunch } from '@/lib/launch';
import { publicOrigin } from '@/lib/origins';

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  const user = await sessionUser();
  if (!user) {
    const picks = await pageAnnouncements('anon');
    return (
      <>
        <Announcements picks={picks} />
        <SlimChrome>{children}</SlimChrome>
      </>
    );
  }
  const admin = await isAdminUser(getDeps(), user);
  const [counts, picks, signIn] = await Promise.all([
    countsOrNull('Dashboard', () => dashCounts(getDeps().db, user.id, admin)),
    pageAnnouncements(admin ? 'admin' : 'user'),
    countsOrNull('Sign-in login', () => signInLogin(getDeps().db, user)),
  ]);
  const flags = admin ? { dnsDryRun: process.env.DNS_DRY_RUN === '1', prelaunch: isPrelaunch() } : null;
  return (
    <>
      <Announcements picks={picks} />
      <DashChrome viewer={{ id: user.id, login: user.login, admin, signIn: signIn ?? { provider: user.provider, login: user.login } }} counts={counts} guidesUrl={`${publicOrigin()}/guides`} flags={flags}>
        {children}
      </DashChrome>
    </>
  );
}
