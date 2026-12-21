'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@/components/ui/icon';
import { ProviderIcon } from '@/components/ui/provider-icon';
import { loginText, PROVIDER_NAMES } from '@/lib/account/provider-login';
import { HELP_MAILTO, initial, type DashViewer } from './nav';
import s from './dash.module.css';

type Props = {
  viewer: DashViewer;
  guidesUrl: string;
  signOutAction: () => void | Promise<void>;
};

/** Initials, not the GitHub avatar: loading it would send every visitor's IP to GitHub. */
export function Avatar({ login }: { login: string }) {
  return (
    <span className={s.avatar} data-avatar aria-hidden="true">
      {initial(login)}
    </span>
  );
}

/**
 * The account button and its menu. A disclosure, not an ARIA menu: a button with
 * aria-expanded/aria-controls over a list of ordinary links, so Tab moves through the items. Escape closes it and puts
 * focus back on the button; a press outside closes it, and so does tabbing out or going to another page.
 * Sign out is a POST (a server action form), never a GET link. It sits at the foot of the sidebar: the initials badge,
 * the login and the account signed in with; the menu opens upwards. Collapsed, and on phones (the sidebar is then the
 * top band), only the badge shows and on phones the menu opens downwards.
 */
export function AccountMenu({ viewer, guidesUrl, signOutAction }: Props) {
  const pathname = usePathname() ?? '';
  // Open for the page it was opened on: navigating away closes it without an effect.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  // The account signed in with: its login there and its provider's mark ("GitLab @alice"). Older callers pass none.
  const signIn = viewer.signIn?.provider ? viewer.signIn : null;
  const shown = signIn?.login ?? viewer.login;
  const via = signIn?.provider ? PROVIDER_NAMES[signIn.provider] : null;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpenOn(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpenOn(null);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const onBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (open && next && !root.current?.contains(next)) setOpenOn(null);
  };

  return (
    <div ref={root} className={s.acct} onBlur={onBlur}>
      <button
        ref={button}
        type="button"
        className={s.me}
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`Account menu for ${shown}${via ? ` (${via})` : ''}`}
        title={signIn ? loginText(signIn) : viewer.login}
        onClick={() => setOpenOn(open ? null : pathname)}
      >
        <Avatar login={viewer.login} />
        <span className={s.who} aria-hidden="true">
          <span className={s.login}>{viewer.login}</span>
          <span className={s.role}>{signIn ? loginText(signIn) : viewer.admin ? 'Admin' : 'Account'}</span>
        </span>
        <span className={s.updown} aria-hidden="true">
          <Icon name="updown" small />
        </span>
      </button>
      <div id={menuId} className={s.menu} hidden={!open}>
        <p className={s.menuWho}>
          {signIn?.provider && <ProviderIcon provider={signIn.provider} />}
          <span className={s.login}>{shown}</span>
          {viewer.admin && <small className={s.role}>Admin</small>}
        </p>
        <ul className={s.menuList}>
          <li>
            <Link href="/account" className={s.menuItem} aria-current={pathname === '/account' ? 'page' : undefined}>
              <Icon name="user" small />
              Account and data
            </Link>
          </li>
          <li>
            <a href={guidesUrl} target="_blank" rel="noopener noreferrer" className={s.menuItem}>
              <Icon name="book" small />
              Host guides
              <Icon name="external" small />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
          <li>
            <a href={HELP_MAILTO} className={s.menuItem}>
              <Icon name="help" small />
              <span className={s.menuText}>
                Help
                <span className={s.menuHint}>support@podu.dev</span>
              </span>
            </a>
          </li>
          <li className={s.menuSep}>
            <form action={signOutAction}>
              <button type="submit" className={s.menuItem}>
                <Icon name="signout" small />
                Sign out
              </button>
            </form>
          </li>
        </ul>
      </div>
    </div>
  );
}
