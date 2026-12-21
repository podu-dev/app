import { requireAdminPage } from '@/lib/auth/require';
import { loadHealth, readOrNull } from '@/lib/admin/health';
import { getDeps } from '@/lib/deps';
import { aiCheckStatus } from '@/lib/security/ai-usage';
import { adminMetadata } from '../shell';
import { AdminPage } from '../ops-ui';
import { SystemView } from './system-view';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('System');

/** Admin › System: the technical side of Podu in one place. Overview still lists any problem under Needs you. */
export default async function AdminSystemPage() {
  await requireAdminPage('/admin/system');
  const now = new Date();
  const deps = getDeps();
  const [health, ai] = await Promise.all([loadHealth(deps, now), readOrNull('AI page check status', () => aiCheckStatus(deps.db, now))]);
  return (
    <AdminPage title="System" sub="Database, DNS, backup, mail, Podu Desk and scheduled jobs.">
      <SystemView health={health} ai={ai} now={now} />
    </AdminPage>
  );
}
