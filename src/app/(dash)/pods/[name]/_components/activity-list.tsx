'use client';

import { useRef, useState } from 'react';
import btn from '@/components/button.module.css';
import type { ActivityItem } from '@/lib/pods/activity';
import s from './pod.module.css';

/** Lines shown before "Show all". */
export const ACTIVITY_FIRST = 10;
const WHEN = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
export const activityTime = (iso: string) => `${WHEN.format(new Date(iso))} UTC`;

/** The pod's Activity, newest first: the first ten lines, then all of them (at most ACTIVITY_LIMIT) on request. */
export function ActivityList({ items }: { items: ActivityItem[] }) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  if (items.length === 0) return <p className={s.small}>Nothing yet.</p>;
  const shown = all ? items : items.slice(0, ACTIVITY_FIRST);
  const more = () => {
    setAll(true);
    // Focus moves to the first newly shown line, so keyboard users carry on reading where they were.
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>('li')[ACTIVITY_FIRST]?.focus());
  };
  return (
    <>
      <ol ref={list} className={s.activity} aria-label="Activity, newest first">
        {shown.map((a) => (
          <li key={a.id} tabIndex={-1}>
            <span>
              <span className={s.actor}>{a.actor}</span> · {a.text}
            </span>
            <time dateTime={a.at}>{activityTime(a.at)}</time>
          </li>
        ))}
      </ol>
      {!all && items.length > ACTIVITY_FIRST && (
        <div className={s.row}>
          <button type="button" className={`${btn.secondary} ${btn.sm}`} onClick={more}>
            Show all {items.length}
          </button>
        </div>
      )}
    </>
  );
}
