import { Announcements } from '@/components/announcements/announcements';
import { pageAnnouncements } from '@/lib/announcements/page';

export default async function SlimLayout({ children }: { children: React.ReactNode }) {
  const picks = await pageAnnouncements('anon');
  return (
    <>
      <Announcements picks={picks} />
      {children}
    </>
  );
}
