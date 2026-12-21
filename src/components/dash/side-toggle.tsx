'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@/components/ui/icon';
import s from './dash.module.css';

/** The <html> attribute and the localStorage key for the desktop sidebar's size. */
export const SIDE_ATTR = 'data-side';
export const SIDE_KEY = 'podu.sidebar';

/**
 * Runs before the page paints (an inline script at the top of the chrome), so a collapsed sidebar never flashes open.
 * Reads the saved choice; anything but "mini" leaves the full sidebar.
 */
export const SIDE_BOOT = `try{if(localStorage.getItem('${SIDE_KEY}')==='mini')document.documentElement.setAttribute('${SIDE_ATTR}','mini')}catch(e){}`;

/**
 * Wide screens only: shrinks the sidebar to icons, or opens it back to icons and labels. The choice is kept in this
 * browser. Labels stay in the page for screen readers; each link also gets its label as a tooltip while collapsed.
 */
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
      // Private mode: the choice lasts for this page only.
    }
  };
  return (
    <button type="button" className={s.sideToggle} onClick={toggle} aria-expanded={!mini} aria-label={mini ? 'Expand sidebar' : 'Collapse sidebar'} title={mini ? 'Expand sidebar' : 'Collapse sidebar'}>
      <Icon name={mini ? 'panelOpen' : 'panelClose'} />
    </button>
  );
}
