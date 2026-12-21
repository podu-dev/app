'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * State for "Remove … ?" confirmations on the pod page (removing a live DNS record asks first),
 * shown in the shared ConfirmDialog. `ask` opens it for one item, remembering the Remove button that opened it.
 * `cancel` closes it and puts focus back on that button. `done` closes it after a removal: the item is on its way out,
 * so focus moves on to `statusLine` (the section's role=status line, tabIndex -1) once the dialog has closed.
 */
export function useRemoveConfirm<T>() {
  const [target, setTarget] = useState<{ item: T; opener: HTMLElement } | null>(null);
  const [error, setError] = useState('');
  const statusLine = useRef<HTMLParagraphElement>(null);
  const focusStatus = useRef(false);
  // Runs after the dialog's own cleanup (which hands focus back to the opener), so the status line wins.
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
      // Some browsers don't focus a button on click, so the dialog can't always find it: focus it here too.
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
