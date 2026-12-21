import { requireAdminPage } from '@/lib/auth/require';
import { adminMetadata } from '../../shell';
import { AdminPage } from '../../ops-ui';
import { AnnouncementForm } from '../announcement-form';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('New announcement');

/** Admin › Announcements › New: the form with its live preview. */
export default async function NewAnnouncementPage() {
  await requireAdminPage('/admin/announcements/new');
  return (
    <AdminPage title="New announcement" sub="Write the message, choose where it shows and who sees it. The preview follows as you type.">
      <AnnouncementForm />
    </AdminPage>
  );
}
