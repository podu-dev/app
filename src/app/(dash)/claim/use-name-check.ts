'use client';

import { useEffect, useRef, useState } from 'react';
import { NETWORK_ERROR, toResult, type Result } from './name-result';

const DEBOUNCE_MS = 400;
const IDLE: Result = { kind: 'idle' };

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
