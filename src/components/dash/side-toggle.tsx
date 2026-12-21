'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/ui/icon';
import s from './dash.module.css';

export const SIDE_ATTR = 'data-side';
export const SIDE_KEY = 'podu.sidebar';

export const SIDE_BOOT = `try{if(localStorage.getItem('${SIDE_KEY}')==='mini')document.documentElement.setAttribute('${SIDE_ATTR}','mini')}catch(e){}`;

export function SideToggle() {
  const [mini, setMini] = useState(false);
  useEffect(() => {
    setMini(document.documentElement.getAttribute(SIDE_ATTR) === 'mini');
  }, []);
  const toggle = () => {
    const next = !mini;
    setMini(next);
    const root = document.documentElement;
    if (next) root.setAttribute(SIDE_ATTR, 'mini');
    else root.removeAttribute(SIDE_ATTR);
    try {
      localStorage.setItem(SIDE_KEY, next ? 'mini' : 'full');
    } catch {
    }
  };
  return (
    <button type="button" className={s.sideToggle} onClick={toggle} aria-expanded={!mini} aria-label={mini ? 'Expand sidebar' : 'Collapse sidebar'} title={mini ? 'Expand sidebar' : 'Collapse sidebar'}>
      <Icon name={mini ? 'panelOpen' : 'panelClose'} />
    </button>
  );
}
