import { requireAdminPage } from '@/lib/auth/require';
import { loadHealth } from '@/lib/admin/health';
import { getDeps } from '@/lib/deps';
import { adminMetadata } from '../shell';
import { AdminPage } from '../ops-ui';
import { SystemView } from './system-view';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('System');

export default async function AdminSystemPage() {
  await requireAdminPage('/admin/system');
  const now = new Date();
  const health = await loadHealth(getDeps(), now);
  return (
    <AdminPage title="System" sub="Database, DNS, backup, mail, Podu Desk and scheduled jobs.">
      <SystemView health={health} now={now} />
    </AdminPage>
  );
}
