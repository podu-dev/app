'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import s from './clamp.module.css';

/**
 * Long text cut to a few lines, with "Show more" only when it really is cut. The full text is always in the page (screen
 * readers and search get all of it); only its height is limited.
 */
export function Clamp({ children, lines = 2, className }: { children: React.ReactNode; lines?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [children]);
  return (
    <span className={className ? `${s.wrap} ${className}` : s.wrap}>
      <span ref={ref} className={open ? s.text : `${s.text} ${s.clamped}`} style={{ WebkitLineClamp: open ? undefined : lines }}>
        {children}
      </span>
      {(cut || open) && (
        <button type="button" className={s.more} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </span>
  );
}
