'use client';

import { useEffect, useRef, useState } from 'react';
import { NETWORK_ERROR, toResult, type Result } from './name-result';

const DEBOUNCE_MS = 400;
const IDLE: Result = { kind: 'idle' };

/**
 * Checks `name` with POST /api/claim/check (signed in, same origin, per-user limit): at once for the first (prefilled)
 * name, then debounced while typing.
 * A result only counts for the name it was fetched for, so a stale "Free." never shows for a newer name.
 */
export function useNameCheck(name: string): Result {
  const [seen, setSeen] = useState<{ name: string; result: Result } | null>(null);
  const first = useRef(true);

  useEffect(() => {
    if (!name) return;
    const ctrl = new AbortController();
    const run = async () => {
      try {
        const res = await fetch('/api/claim/check', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name }),
          signal: ctrl.signal,
        });
        const body: unknown = await res.json().catch(() => null);
        if (!ctrl.signal.aborted) setSeen({ name, result: toResult(name, res.ok, body) });
      } catch {
        // An aborted request was replaced by a newer name; anything else is a network failure.
        if (!ctrl.signal.aborted) setSeen({ name, result: { kind: 'error', message: NETWORK_ERROR } });
      }
    };
    const timer = setTimeout(() => void run(), first.current ? 0 : DEBOUNCE_MS);
    first.current = false;
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [name]);

  return name && seen?.name === name ? seen.result : IDLE;
}
