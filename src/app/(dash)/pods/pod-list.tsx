'use client';

import { useMemo, useState } from 'react';
import { applyListQuery, DEFAULT_QUERY, listQueryString, matchesStatus, normaliseSearch, SORTS, STATUS_FILTERS, type ListQuery, type SortKey, type StatusFilter } from './list-state';
import type { PodSummary } from './pod-summary';
import btn from '@/components/button.module.css';
import { EmptyState } from '@/components/ui/states';
import { SearchField, SelectField, Toolbar } from '@/components/ui/toolbar';
import { PodRow } from './pod-row';
import s from './my-pods.module.css';

/** The status strip over the list: a count per kind, each a toggle for the status filter. */
const STRIP: readonly { key: StatusFilter; label: string; sub: string; dot: string }[] = [
  { key: 'live', label: 'Live', sub: 'reaching your site', dot: 'var(--pea)' },
  { key: 'setting-up', label: 'Setting up', sub: 'waiting for your host', dot: 'var(--bridge)' },
  { key: 'needs-you', label: 'Needs you', sub: 'not reaching site', dot: 'var(--dot-warn)' },
  { key: 'reserved', label: 'Reserved', sub: 'not pointed yet', dot: 'var(--control)' },
];

/**
 * The status strip, then the list with its search, status filter and sort. Filtering is client-side (at most 100 pods per user); the state
 * is mirrored into the URL with history.replaceState (no server round trip), so a reload or a shared link keeps it.
 */
export function PodList({ pods, initial }: { pods: PodSummary[]; initial: ListQuery }) {
  const [query, setQuery] = useState<ListQuery>(initial);
  const shown = useMemo(() => applyListQuery(pods, query), [pods, query]);
  const counts = useMemo(() => {
    const c = new Map<StatusFilter, number>();
    for (const f of STATUS_FILTERS) c.set(f.key, pods.filter((p) => matchesStatus(p.state.key, f.key)).length);
    return c;
  }, [pods]);
  const filtered = query.q !== '' || query.status !== 'all';

  function update(next: ListQuery) {
    setQuery(next);
    const qs = listQueryString(next);
    window.history.replaceState(window.history.state, '', qs ? `/pods?${qs}` : '/pods');
  }
  const clear = () => update({ ...DEFAULT_QUERY, sort: query.sort });

  return (
    <section className={s.listSection} aria-label="Your pods">
      <ul className={s.strip} aria-label="Pods by status">
        {STRIP.map((c) => {
          const on = query.status === c.key;
          return (
            <li key={c.key}>
              <button type="button" className={s.cell} aria-pressed={on} onClick={() => update({ ...query, status: on ? 'all' : c.key })}>
                <span className={s.cellHead}>
                  <span className={s.dot} style={{ color: c.dot }} aria-hidden="true" />
                  {c.label}
                </span>
                <span className={s.cellBody}>
                  <span className={s.big}>{counts.get(c.key) ?? 0}</span>
                  <span className={s.small}>{c.sub}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className={s.pods}>
      <div role="search" aria-label="Find pods" className={s.find}>
        <Toolbar>
          <SearchField
            label="Search pods"
            placeholder="Search pods"
            value={query.q}
            onChange={(e) => update({ ...query, q: normaliseSearch(e.target.value) })}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={63}
          />
          <SelectField
            label="Status"
            value={query.status}
            onChange={(e) => update({ ...query, status: e.target.value as StatusFilter })}
            options={STATUS_FILTERS.map((f) => ({ value: f.key, label: `${f.key === 'all' ? 'All statuses' : f.label} (${counts.get(f.key) ?? 0})` }))}
          />
          <SelectField
            label="Sort"
            value={query.sort}
            onChange={(e) => update({ ...query, sort: e.target.value as SortKey })}
            options={SORTS.map((o) => ({ value: o.key, label: o.label }))}
          />
        </Toolbar>
      </div>

      {/* Always in the page, so a screen reader announces the count when a filter changes it. */}
      <div className={s.resultLine} data-empty={!filtered || undefined}>
        <p role="status" className={s.small}>
          {filtered ? `Showing ${shown.length} of ${pods.length} ${pods.length === 1 ? 'pod' : 'pods'}` : ''}
        </p>
        {filtered && shown.length > 0 && (
          <button type="button" className={`${btn.link} ${s.clear}`} onClick={clear}>
            Clear filters
          </button>
        )}
      </div>

      {shown.length === 0 ? (
        <EmptyState
          title="No matches"
          icon="search"
          action={
            <button type="button" className={`${btn.secondary} ${btn.sm}`} onClick={clear}>
              Clear filters
            </button>
          }
        >
          No pods match your search and filter.
        </EmptyState>
      ) : (
        <>
          <div className={`${s.grid} ${s.head}`} aria-hidden="true">
            <span>Pod</span>
            <span>Host</span>
            <span>Status</span>
            <span>Last check</span>
            <span />
          </div>
          <ul className={s.list}>
            {shown.map((p) => (
              <li key={p.name} className={s.item}>
                <PodRow pod={p} />
              </li>
            ))}
          </ul>
        </>
      )}
      </div>
    </section>
  );
}
