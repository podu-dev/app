import Link from 'next/link';
import btn from '@/components/button.module.css';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/states';
import { TableBox, tableCell } from '@/components/ui/table-box';
import { requireAdminPage } from '@/lib/auth/require';
import { announcementState, type Announcement } from '@/lib/announcements/rules';
import { listAnnouncements } from '@/lib/announcements/store';
import { getDeps } from '@/lib/deps';
import { adminMetadata, type SearchParams } from '../shell';
import { AdminPage, stamp } from '../ops-ui';
import { AnnouncementRowActions } from './announcement-row-actions';
import { KIND_LABEL, STATE_CHIP, WHERE_LABEL, WHO_LABEL } from './labels';
import s from './announcements.module.css';
import ops from '../ops.module.css';


/** Where it shows, as words for "Bar on the dashboard and website, for everyone". */
const WHERE_PHRASE: Record<keyof typeof WHERE_LABEL, string> = { dash: 'the dashboard', www: 'the website', both: 'the dashboard and website' };
export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Announcements');

const NEW = '/admin/announcements/new';

/** The dates under a status chip: when a scheduled one starts, when an ended one ended, or the window of a showing one. */
function dates(a: Pick<Announcement, 'startsAt' | 'endsAt'>, state: ReturnType<typeof announcementState>): string[] {
  const from = a.startsAt ? `From ${stamp(a.startsAt.toISOString())}` : null;
  const until = a.endsAt ? `Until ${stamp(a.endsAt.toISOString())}` : null;
  if (state === 'scheduled') return [from, until].filter((x): x is string => x !== null);
  if (state === 'ended') return until ? [until] : [];
  return [from, until].filter((x): x is string => x !== null);
}

/** Admin › Announcements: every bar and popup, newest first, with its status and an on/off switch. */
export default async function AdminAnnouncementsPage({ searchParams }: { searchParams: SearchParams }) {
  await searchParams;
  await requireAdminPage('/admin/announcements');
  const rows = await listAnnouncements(getDeps());
  const now = new Date();
  const newButton = (
    <Link href={NEW} className={`${btn.primary} ${btn.sm}`}>
      New announcement
    </Link>
  );
  return (
    <AdminPage title="Announcements" sub="Bars and popups on the dashboard and the website. A change shows within a minute." actions={rows.length > 0 ? newButton : undefined}>
      {rows.length === 0 ? (
        <EmptyState title="No announcements yet." icon="megaphone" action={newButton}>
          A bar sits at the top of every page. A popup opens once the page has loaded.
        </EmptyState>
      ) : (
        <section className={ops.section} aria-label="All announcements">
          <p className={ops.note}>Only the newest bar and the newest popup show at a time.</p>
          <TableBox label="Announcements table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Announcement</th>
                  <th scope="col">Status</th>
                  <th scope="col" className={tableCell.r}>
                    <span className="sr-only">On or off, and delete</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => {
                  const state = announcementState(a, now);
                  const chip = STATE_CHIP[state];
                  return (
                    <tr key={a.id}>
                      <td className={s.titleCell}>
                        <Link href={`/admin/announcements/${a.id}`} className={ops.cellLink}>
                          {a.title}
                        </Link>
                        {/* Kind, place and audience in one quiet line instead of three columns. */}
                        <span className={ops.cellSub}>
                          {KIND_LABEL[a.kind]} on {WHERE_PHRASE[a.where]}, for {WHO_LABEL[a.audience].toLowerCase()}
                        </span>
                      </td>
                      <td>
                        <Badge tone={chip.tone} dot>
                          {chip.word}
                        </Badge>
                        {dates(a, state).map((d) => (
                          <span key={d} className={s.when}>
                            {d}
                          </span>
                        ))}
                      </td>
                      <td className={tableCell.r}>
                        <AnnouncementRowActions id={a.id} title={a.title} enabled={a.enabled} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableBox>
        </section>
      )}
    </AdminPage>
  );
}
