'use client';

import { useEffect, useRef } from 'react';
import s from './table-box.module.css';

const STATUS_HEAD = /^(status|state)$/i;

export function CardLabels() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const box = ref.current?.parentElement;
    if (!box) return;
    const label = () => {
      for (const table of box.querySelectorAll('table')) {
        const heads = [...table.querySelectorAll('thead th')].map((th) => {
          const sr = th.querySelector('.sr-only');
          return sr && th.textContent === sr.textContent ? '' : (th.textContent ?? '').trim();
        });
        for (const tr of table.querySelectorAll('tbody tr')) {
          let col = 0;
          let firstMeta = true;
          for (const td of tr.children) {
            const head = heads[col] ?? '';
            const role =
              col === 0 ? 'title' : td.classList.contains(s.r) ? 'action' : STATUS_HEAD.test(head) ? 'status' : 'meta';
            if (td.getAttribute('data-label') !== head) td.setAttribute('data-label', head);
            if (td.getAttribute('data-cell') !== role) td.setAttribute('data-cell', role);
            const first = role === 'meta' && firstMeta && td.textContent?.trim() !== '';
            if (first) firstMeta = false;
            td.toggleAttribute('data-first', first);
            col += (td as HTMLTableCellElement).colSpan || 1;
          }
        }
      }
    };
    label();
    const mo = new MutationObserver(label);
    mo.observe(box, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);
  return <span ref={ref} hidden />;
}
