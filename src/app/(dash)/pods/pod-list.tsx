'use client';

import { useMemo, useState } from 'react';
import { applyListQuery, DEFAULT_QUERY, listQueryString, normaliseSearch, SORTS, STATUS_FILTERS, type ListQuery, type SortKey, type StatusFilter } from './list-state';
import type { PodSummary } from './pod-summary';
import btn from '@/components/button.module.css';
import { EmptyState } from '@/components/ui/states';
import { SearchField, SelectField, Toolbar } from '@/components/ui/toolbar';
import { PodRow } from './pod-row';
import s from './my-pods.module.css';

export function PodList({ pods, initial }: { pods: PodSummary[]; initial: ListQuery }) {
  const [query, setQuery] = useState<ListQuery>(initial);
  const shown = useMemo(() => applyListQuery(pods, query), [pods, query]);
  const counts = useMemo(() => {
    const c = new Map<StatusFilter, number>([['all', pods.length]]);
    for (const p of pods) if (p.state.key !== 'deleting') c.set(p.state.key, (c.get(p.state.key) ?? 0) + 1);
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
      <div role="search" aria-label="Find pods">
        <Toolbar>
          <SearchField
            label="Search pods"
            placeholder="Search by name"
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

      <div className={s.resultLine}>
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
        <div className={s.pods}>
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
        </div>
      )}
    </section>
  );
}
