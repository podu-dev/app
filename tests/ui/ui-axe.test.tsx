import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => '/admin/announcements' }));

import { Stat, Stats } from '@/components/ui/stat';
import { KvList } from '@/components/ui/kv-list';
import { Badge } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { Meter } from '@/components/ui/meter';
import { SearchField, SelectField, Toolbar } from '@/components/ui/toolbar';
import { Pager, SortHeader, TableBox } from '@/components/ui/table-box';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { SettingRow } from '@/components/ui/setting-row';
import { AnnouncementForm } from '@/app/(dash)/admin/announcements/announcement-form';
import { AnnouncementRowActions } from '@/app/(dash)/admin/announcements/announcement-row-actions';
import { SystemView } from '@/app/(dash)/admin/system/system-view';
import type { Health } from '@/lib/admin/health';

/** The shared parts pass axe's structural rules (colour contrast is not computed in jsdom). */
async function violations(el: Element) {
  const r = await axe.run(el, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.nodes.length}`);
}

describe('shared UI parts under axe', () => {
  it('Stats: a labelled panel of term/value pairs with no axe violations (dlitem/definition-list)', async () => {
    const { container } = render(
      <Stats label="Pods by status">
        <Stat label="Live" value={12} sub="2 new" />
        <Stat label="Last backup" value={null} />
      </Stats>,
    );
    expect(await violations(container)).toEqual([]);
  });

  it('KvList has no axe violations', async () => {
    const { container } = render(<KvList items={[{ key: 'o', label: 'Owner', value: 'alice' }]} />);
    expect(await violations(container)).toEqual([]);
  });

  it('the rest of the shared parts have no axe violations', async () => {
    const { container } = render(
      <main>
        <h1>Parts</h1>
        <Badge tone="ok" dot>Live</Badge>
        <Callout tone="warn" title="Heads up." action={<a href="/x">See</a>}>Text</Callout>
        <Meter value={3} max={5} label="Pods used" />
        <Toolbar label="Filters">
          <SearchField label="Filter pods" name="q" />
          <SelectField label="Status" name="s" options={[{ value: '', label: 'Any status' }]} />
        </Toolbar>
        <TableBox label="Pods" footer={<Pager from={1} to={2} total={2} />}>
          <table>
            <thead>
              <tr>
                <SortHeader label="Name" direction="ascending" href="?s=name" />
                <SortHeader label="Owner" onSort={() => {}} />
              </tr>
            </thead>
            <tbody>
              <tr><td>a</td><td>b</td></tr>
            </tbody>
          </table>
        </TableBox>
        <EmptyState title="No pods yet" action={<a href="/claim">Claim a pod</a>}>Nothing.</EmptyState>
        <ErrorState title="Failed" retryHref="/pods" />
        <LoadingState label="Loading" />
        <SettingRow title="Delete account" description="Gone for good.">
          <button type="button">Delete</button>
        </SettingRow>
      </main>,
    );
    expect(await violations(container)).toEqual([]);
  });

  it('Admin › Announcements form (bar and popup preview, with a link and field errors) has no axe violations; the preview is no landmark', async () => {
    const { container } = render(
      <main>
        <h1>New announcement</h1>
        <AnnouncementForm />
      </main>,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Link text' }), { target: { value: 'Details' } });
    fireEvent.change(screen.getByRole('textbox', { name: /Link address/ }), { target: { value: 'https://example.com/' } });
    expect(await violations(container)).toEqual([]);
    expect(container.querySelectorAll('aside, dialog, [role="dialog"], [role="complementary"]')).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: 'Popup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save announcement' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
    expect(container.querySelectorAll('aside, dialog, [role="dialog"], [role="complementary"]')).toHaveLength(0);
  });

  it('Admin › Announcements row actions (switch, delete, confirm dialog) have no axe violations', async () => {
    const { container } = render(
      <main>
        <h1>Announcements</h1>
        <table>
          <tbody>
            <tr>
              <td>Launch bar</td>
              <td>
                <AnnouncementRowActions id={1} title="Launch bar" enabled />
              </td>
            </tr>
          </tbody>
        </table>
      </main>,
    );
    expect(await violations(container)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Launch bar' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete this announcement?' })).toBeInTheDocument();
    expect(await violations(document.body)).toEqual([]);
  });

  it('Admin › System (problems, health list, jobs table; and with nothing readable) has no axe violations', async () => {
    const now = new Date('2027-03-01T12:00:00.000Z');
    const at = '2027-03-01T10:00:00.000Z';
    const health: Health = {
      db: { ok: true, ms: 4 },
      cron: [
        { job: 'sync', label: 'DNS sync', every: 'Every 5 minutes', staleAfterMs: 1, href: '/admin/dns', state: 'failed', lastStartedAt: null, lastOkAt: at, lastErrorAt: at, lastError: 'http_500', summary: null },
        { job: 'scan', label: 'Health scan', every: 'Every 30 minutes', staleAfterMs: 1, state: 'never', lastStartedAt: null, lastOkAt: null, lastErrorAt: null, lastError: null, summary: null },
      ],
      backup: { latestCopy: '2027-02-28', stale: false, last: 'complete' },
      mail: { state: 'needs_reconnect', failing: false } as Health['mail'],
      dns: { provider: 'spaceship', dryRun: true },
      desk: { configured: false, pending: 2, oldestPendingAt: null, gaveUp: 0, lastSentAt: null, lastError: 'not_configured' },
    };
    const { container, unmount } = render(
      <main>
        <h1>System</h1>
        <SystemView health={health} now={now} />
      </main>,
    );
    expect(await violations(container)).toEqual([]);
    unmount();
    const down = render(
      <main>
        <h1>System</h1>
        <SystemView health={{ ...health, db: { ok: false, ms: null }, cron: null, backup: null, mail: null, desk: null }} now={now} />
      </main>,
    );
    expect(await violations(down.container)).toEqual([]);
  });
});
