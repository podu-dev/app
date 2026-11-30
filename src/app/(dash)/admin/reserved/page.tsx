import Link from 'next/link';
import btn from '@/components/button.module.css';
import { Badge } from '@/components/ui/badge';
import { KvList } from '@/components/ui/kv-list';
import { EmptyState } from '@/components/ui/states';
import { TableBox, tableCell } from '@/components/ui/table-box';
import { SearchField, Toolbar } from '@/components/ui/toolbar';
import { pathWithQuery, requireAdminPage } from '@/lib/auth/require';
import { CODE_GROUPS, checkReservedName, listOverrides, type NameCheck } from '@/lib/admin/reserved';
import { getDeps } from '@/lib/deps';
import { adminMetadata, param, type SearchParams } from '../shell';
import { AdminPage, Panel, Section, When, fullDay } from '../ops-ui';
import { CATEGORY_LABEL, MATCH_LABEL, RULE_TEXT, VERDICT } from './labels';
import { AddOverride, RemoveOverride } from './reserved-forms';
import s from '../ops.module.css';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Reserved names');

const SHOWN = 12;

function why(c: NameCheck): string {
  if ((c.rule === 'listed' || c.rule === 'generic') && c.entry) {
    const where = c.entry.source === 'code' ? 'the built-in list' : 'your overrides';
    const cat = CATEGORY_LABEL[c.entry.reason] ?? c.entry.reason;
    return c.rule === 'generic'
      ? `On ${where} as a generic word (${MATCH_LABEL[c.entry.match].toLowerCase()}): people ask for it and you decide in Requests.`
      : `On ${where} as ${cat.toLowerCase()} (${MATCH_LABEL[c.entry.match].toLowerCase()}). Never claimable.`;
  }
  return RULE_TEXT[c.rule as keyof typeof RULE_TEXT] ?? '';
}

function CheckResult({ c }: { c: NameCheck }) {
  const v = VERDICT[c.verdict.kind];
  return (
    <Panel id="check-result" title={`${c.name || 'That name'}: why`} aside={<Badge tone={v.tone}>{v.word}</Badge>}>
      <div className={s.panelBody}>
        <p className={s.small} role="status">
          {why(c)}
        </p>
        {c.verdict.kind !== 'ok' && (
          <p className={s.note}>
            People see: <q>{c.verdict.message}</q>
          </p>
        )}
        <KvList
          items={[
            {
              key: 'override',
              label: 'Your override',
              value: c.override ? `${c.override.action === 'allow' ? 'Allowed' : 'Reserved'}: ${c.override.reason}` : <span className={s.muted}>None</span>,
            },
            {
              key: 'pod',
              label: 'Pod with this name',
              value: c.pod ? (
                <Link href={`/admin/pods/${c.name}`} className={s.cellLink}>
                  Yes, @{c.pod.owner}
                </Link>
              ) : (
                <span className={s.muted}>None</span>
              ),
            },
            { key: 'request', label: 'Open name request', value: c.openRequest ? <Link href="/admin/queue?type=name" className={s.cellLink}>Yes, in Requests</Link> : <span className={s.muted}>None</span> },
          ]}
        />
      </div>
    </Panel>
  );
}

export default async function AdminReservedPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  await requireAdminPage(pathWithQuery('/admin/reserved', sp));
  const check = param(sp, 'check');
  const deps = getDeps();
  const [rows, result] = await Promise.all([listOverrides(deps), check ? checkReservedName(deps, check) : null]);
  return (
    <AdminPage
      title="Reserved names"
      sub="Names nobody can claim, or only on request: Podu’s own and technical names, well-known brands, short and sensitive names. The built-in list changes with the code; your own entries change here and reach the name check within a minute."
    >
      <AddOverride />

      <Section id="check" title="Why is a name blocked?">
        <form method="get" action="/admin/reserved#check" role="search" aria-label="Check a name">
          <Toolbar>
            <SearchField label="Name to check" placeholder="Name to check, like paypal-login" name="check" defaultValue={check} maxLength={63} autoCapitalize="off" spellCheck={false} />
            <button type="submit" className={`${btn.secondary} ${btn.sm}`}>
              Check
            </button>
          </Toolbar>
        </form>
        {result && <CheckResult c={result} />}
      </Section>

      <Section id="overrides" title="Your entries">
        {rows.length === 0 ? (
          <EmptyState title="No entries yet" icon="lock" level={3}>
            Names you reserve or allow show up here.
          </EmptyState>
        ) : (
          <TableBox label="Your entries table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Action</th>
                  <th scope="col">Category</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Added</th>
                  <th scope="col" className={tableCell.r}>
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.name}>
                    <td className={s.podCell}>
                      <span className={s.mono}>{o.name}</span>
                    </td>
                    <td>{o.action === 'allow' ? <Badge tone="ok">Allowed</Badge> : <Badge tone="bad">Reserved</Badge>}</td>
                    <td>
                      {o.action === 'add' ? CATEGORY_LABEL[o.category ?? 'platform'] : <span className={s.muted}>–</span>}
                      {o.action === 'add' && <span className={s.cellSub}>{MATCH_LABEL[o.match]}</span>}
                    </td>
                    <td className={tableCell.wrap}>{o.reason}</td>
                    <td>
                      <When iso={o.createdAt} text={fullDay(o.createdAt)} />
                    </td>
                    <td className={tableCell.r}>
                      <RemoveOverride name={o.name} action={o.action} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        )}
      </Section>

      <Section id="builtin" title="Built-in list">
        <TableBox label="Built-in list table">
          <table>
            <thead>
              <tr>
                <th scope="col">Category</th>
                <th scope="col">Names</th>
                <th scope="col">Rule</th>
                <th scope="col">
                  <span className="sr-only">Source</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {CODE_GROUPS.map((g) => (
                <tr key={g.category}>
                  <td>
                    {CATEGORY_LABEL[g.category]}
                    <span className={s.cellSub}>{g.names.length} names</span>
                  </td>
                  <td className={tableCell.wrap}>
                    <span className={s.mono}>{g.names.slice(0, SHOWN).join(', ')}</span>
                    {g.names.length > SHOWN && (
                      <details className={s.disclosure}>
                        <summary>Show all {g.names.length}</summary>
                        <p className={s.nameList}>{g.names.join(', ')}</p>
                      </details>
                    )}
                  </td>
                  <td className={tableCell.wrap}>{g.requestOnly ? 'On request' : g.category === 'technical' ? 'Never, can’t be allowed' : 'Never claimable'}</td>
                  <td>
                    <Badge tone="outline">Built-in</Badge>
                  </td>
                </tr>
              ))}
              <tr>
                <td>Offensive</td>
                <td className={tableCell.wrap}>
                  <span className={s.muted}>From the open offensive word list (not shown)</span>
                </td>
                <td className={tableCell.wrap}>Never, can’t be allowed</td>
                <td>
                  <Badge tone="outline">Built-in</Badge>
                </td>
              </tr>
            </tbody>
          </table>
        </TableBox>
        <p className={s.note}>
          Look-alikes of brands and trust words are blocked too, and two-letter names are on request. Use the check above to see which rule applies.
        </p>
      </Section>
    </AdminPage>
  );
}
