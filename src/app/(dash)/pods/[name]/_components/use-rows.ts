'use client';

import { useEffect, useRef, useState } from 'react';

export function useRows<T>(min: number, empty: T, opts: { initial?: readonly T[]; focusFirst?: boolean } = {}) {
  const [rows, setRows] = useState(() => {
    const start = [...(opts.initial ?? [])];
    while (start.length < min) start.push(empty);
    return start.map((value, key) => ({ key, value }));
  });
  const nextKey = useRef(rows.length);
  const focusKey = useRef<number | null>(opts.focusFirst === false ? null : 0);
  const inputs = useRef(new Map<number, HTMLElement>());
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
    focusRef: (key: number) => (el: HTMLElement | null) => {
      if (el) inputs.current.set(key, el);
      else inputs.current.delete(key);
    },
    fallbackRef: (el: HTMLElement | null) => {
      fallback.current = el;
    },
  };
}
