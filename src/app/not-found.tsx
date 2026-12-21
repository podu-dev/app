import Link from 'next/link';
import type { Metadata } from 'next';
import { Announcements } from '@/components/announcements/announcements';
import btn from '@/components/button.module.css';
import { SlimChrome } from '@/components/slim-chrome';
import { Addr, RecLine } from '@/components/ui/rec-line';
import { pageAnnouncements } from '@/lib/announcements/page';
import { sessionUser } from '@/lib/api/http';
import { isAdminUser } from '@/lib/admin/guard';
import { readHintCookie } from '@/lib/admin/session-cookie';
import { hintMatches, twoFactorHint } from '@/lib/admin/two-factor-hint';
import { getDeps } from '@/lib/deps';
import { dashOrigin } from '@/lib/origins';
import s from './not-found.module.css';

export const metadata: Metadata = { title: 'Page not found', robots: { index: false, follow: false } };

/**
 * The dashboard's 404: unknown paths, and notFound() from pages (someone else's pod, Admin
 * for a non-admin). Slim chrome for everyone: it renders in the root layout, outside the signed-in chrome.
 * Role-aware: "Go to My Pods" signed in, "Sign in" signed out. Never a redirect or a link to the public site.
 * The pointer line is a picture: the dashboard's address pointing at "404". It renders outside
 * every route group's layout, so it draws the viewer's bar and popup itself.
 * One extra line for one person only: an admin account that signed in while its provider said two-factor authentication was
 * off sees how to get Admin back. It needs the hint cookie, which the browser sends only to /admin pages and which
 * matches only that account's session (src/lib/admin/two-factor-hint.ts); everyone else sees the plain 404.
 */
export default async function NotFound() {
  const user = await sessionUser();
  const picks = await pageAnnouncements(user ? ((await isAdminUser(getDeps(), user)) ? 'admin' : 'user') : 'anon');
  const showHint = !!user && hintMatches(await readHintCookie(), user);
  return (
    <>
      <Announcements picks={picks} />
      <SlimChrome>
        <div className={s.main}>
          <div aria-hidden="true">
            <RecLine from={<Addr name="" suffix={new URL(dashOrigin()).host} size="md" />} target={null} none="404" spoken={false} />
          </div>
          <h1 className={s.h1}>This page isn&apos;t here.</h1>
          <p className={s.lead}>
            {user ? 'The link may be old, or the pod may belong to someone else. Your pods are always in My Pods.' : 'The link may be old or mistyped. Sign in to see your pods.'}
          </p>
          {user && showHint ? <p className={s.lead}>{twoFactorHint(user.provider)}</p> : null}
          <div className={s.actions}>
            {user ? (
              <Link href="/pods" className={btn.primary}>
                Go to My Pods
              </Link>
            ) : (
              <Link href="/signin" className={btn.primary}>
                Sign in
              </Link>
            )}
          </div>
        </div>
      </SlimChrome>
    </>
  );
}
