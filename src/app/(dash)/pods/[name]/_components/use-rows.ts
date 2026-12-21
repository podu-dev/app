'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Rows with stable keys for a form list, so removing one doesn't shift focus or values onto the wrong input.
 * Starts with `initial` values, padded with `empty` up to `min` rows. Focus goes to the first row when the form opens
 * (unless `focusFirst` is false), to a row just added, and to the neighbour of a removed row (or `onEmpty`'s target).
 */
export function useRows<T>(min: number, empty: T, opts: { initial?: readonly T[]; focusFirst?: boolean } = {}) {
  const [rows, setRows] = useState(() => {
    const start = [...(opts.initial ?? [])];
    while (start.length < min) start.push(empty);
    return start.map((value, key) => ({ key, value }));
  });
  const nextKey = useRef(rows.length);
  const focusKey = useRef<number | null>(opts.focusFirst === false ? null : 0);
  const inputs = useRef(new Map<number, HTMLElement>());
  /** Where focus goes when the last row is removed (an Add button). */
  const fallback = useRef<HTMLElement | null>(null);
  const focusFallback = useRef(false);

  useEffect(() => {
    if (focusFallback.current) {
      focusFallback.current = false;
      fallback.current?.focus();
      return;
    }
    if (focusKey.current === null) return;
    inputs.current.get(focusKey.current)?.focus();
    focusKey.current = null;
  }, [rows]);

  return {
    rows,
    setRow: (key: number, value: T) => setRows((r) => r.map((x) => (x.key === key ? { ...x, value } : x))),
    add: () => {
      const key = nextKey.current++;
      focusKey.current = key;
      setRows((r) => [...r, { key, value: empty }]);
    },
    remove: (i: number) => {
      const next = rows[i + 1] ?? rows[i - 1];
      focusKey.current = next?.key ?? null;
      focusFallback.current = !next;
      setRows((r) => r.filter((_, j) => j !== i));
    },
    /** Ref callback for the row's first input (the one that takes focus). */
    focusRef: (key: number) => (el: HTMLElement | null) => {
      if (el) inputs.current.set(key, el);
      else inputs.current.delete(key);
    },
    /** Ref callback for the element that takes focus once no row is left. */
    fallbackRef: (el: HTMLElement | null) => {
      fallback.current = el;
    },
  };
}
