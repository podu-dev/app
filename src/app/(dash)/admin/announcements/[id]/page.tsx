import { notFound } from 'next/navigation';
import { PageCrumb } from '@/components/dash/page-crumb';
import { routeId } from '@/lib/admin/route';
import { requireAdminPage } from '@/lib/auth/require';
import { getAnnouncement } from '@/lib/announcements/store';
import { getDeps } from '@/lib/deps';
import { adminMetadata } from '../../shell';
import { AdminPage } from '../../ops-ui';
import { AnnouncementForm } from '../announcement-form';
import { formValuesOf } from '../form-values';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Edit announcement');

/** Admin › Announcements › one message: the form filled in from the saved message. Unknown ids are a 404. */
export default async function EditAnnouncementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  await requireAdminPage(`/admin/announcements/${encodeURIComponent(raw)}`);
  const id = routeId(raw);
  if (id === null) notFound();
  const a = await getAnnouncement(getDeps(), id);
  if (!a) notFound();
  return (
    <AdminPage title="Edit announcement" sub="Saving shows the change within a minute. A show-once popup shows once more after an edit.">
      <PageCrumb label={a.title} />
      <AnnouncementForm id={a.id} initial={formValuesOf(a)} />
    </AdminPage>
  );
}
