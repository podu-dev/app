'use client';

import { useEffect, useRef, useState } from 'react';

export function useRemoveConfirm<T>() {
  const [target, setTarget] = useState<{ item: T; opener: HTMLElement } | null>(null);
  const [error, setError] = useState('');
  const statusLine = useRef<HTMLParagraphElement>(null);
  const focusStatus = useRef(false);
  useEffect(() => {
    if (target || !focusStatus.current) return;
    focusStatus.current = false;
    statusLine.current?.focus();
  }, [target]);
  return {
    item: target?.item ?? null,
    open: target !== null,
    error,
    setError,
    statusLine,
    ask: (item: T, opener: HTMLElement) => {
      setError('');
      setTarget({ item, opener });
    },
    cancel: () => {
      const opener = target?.opener;
      setTarget(null);
      setError('');
      requestAnimationFrame(() => {
        if (opener?.isConnected) opener.focus();
      });
    },
    done: () => {
      focusStatus.current = true;
      setTarget(null);
    },
  };
}
