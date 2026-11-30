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
  variant: 'side' | 'phone';
};

export function Avatar({ login }: { login: string }) {
  return (
    <span className={s.avatar} data-avatar aria-hidden="true">
      {initial(login)}
    </span>
  );
}

export function AccountMenu({ viewer, guidesUrl, signOutAction, variant }: Props) {
  const pathname = usePathname() ?? '';
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const phone = variant === 'phone';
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
    <div ref={root} className={phone ? `${s.acct} ${s.acctPhone}` : s.acct} onBlur={onBlur}>
      <button
        ref={button}
        type="button"
        className={phone ? s.meIcon : s.me}
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={phone ? `Account menu for ${shown}${via ? ` (${via})` : ''}` : undefined}
        title={phone ? undefined : signIn ? loginText(signIn) : viewer.login}
        onClick={() => setOpenOn(open ? null : pathname)}
      >
        <Avatar login={viewer.login} />
        {!phone && (
          <>
            <span className={s.who}>
              <span className={s.loginRow}>
                {signIn?.provider && <ProviderIcon provider={signIn.provider} />}
                <span className={s.login}>
                  {shown}
                  <span className="sr-only">
                    {via ? `, signed in with ${via}` : ''}, account menu
                  </span>
                </span>
              </span>
              {viewer.admin && <small className={s.role}>Admin</small>}
            </span>
            <Icon name="updown" small className={s.updown} />
          </>
        )}
      </button>
      <div id={menuId} className={s.menu} hidden={!open}>
        <ul className={s.menuList}>
          <li>
            <Link href="/account" className={s.menuItem} aria-current={pathname === '/account' ? 'page' : undefined}>
              <Icon name="user" small />
              Account and data
            </Link>
          </li>
          {phone && viewer.admin && (
            <li>
              <Link href="/admin" className={s.menuItem}>
                <Icon name="gauge" small />
                Admin
              </Link>
            </li>
          )}
          {phone && (
            <li>
              <a href={guidesUrl} target="_blank" rel="noopener noreferrer" className={s.menuItem}>
                <Icon name="book" small />
                Host guides
                <Icon name="external" small />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </li>
          )}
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
