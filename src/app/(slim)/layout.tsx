import { Announcements } from '@/components/announcements/announcements';
import { pageAnnouncements } from '@/lib/announcements/page';

/**
 * Sign-in and the public report form. Each page brings its own chrome: sign-in is a split page with the wordmark in its
 * night panel; the report form uses the slim header with "Sign in" (src/components/slim-chrome.tsx). Above it, the
 * announcements for everyone: this layout never reads the session, so sign-in stays fast.
 */
export default async function SlimLayout({ children }: { children: React.ReactNode }) {
  const picks = await pageAnnouncements('anon');
  return (
    <>
      <Announcements picks={picks} />
      {children}
    </>
  );
}
