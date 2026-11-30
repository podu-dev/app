'use client';

import { useEffect, useId, useRef } from 'react';
import btn from '@/components/button.module.css';
import { announcementLink, type PublicAnnouncement } from '@/lib/announcements/public';
import s from './announcement-popup.module.css';

function seen(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function markSeen(key: string): void {
  try {
    window.localStorage.setItem(key, '1');
  } catch {
  }
}

function afterLoadAndIdle(fn: () => void): () => void {
  let idle: number | undefined;
  let timer: number | undefined;
  const schedule = () => {
    if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(fn, { timeout: 2000 });
    else timer = window.setTimeout(fn, 200);
  };
  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
  return () => {
    window.removeEventListener('load', schedule);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    if (timer !== undefined) window.clearTimeout(timer);
  };
}

type Content = Pick<PublicAnnouncement, 'tone' | 'title' | 'body' | 'linkText' | 'linkUrl'>;

function PopupContent({ announcement: a, titleId, level = 2, preview = false }: { announcement: Content; titleId: string; level?: 2 | 3; preview?: boolean }) {
  const link = announcementLink(a);
  const H = `h${level}` as 'h2' | 'h3';
  return (
    <>
      <p className={a.tone === 'warning' ? `${s.kicker} ${s.warning}` : s.kicker}>{a.tone === 'warning' ? 'Important' : 'Announcement'}</p>
      <H id={titleId} className={s.title}>
        {a.title}
      </H>
      {a.body && <p className={s.body}>{a.body}</p>}
      {link && (
        <p className={s.linkLine}>
          {preview ? (
            <a role="link" aria-disabled="true" className={s.link}>
              {link.text}
            </a>
          ) : (
            <a href={link.href} rel={link.rel} className={s.link}>
              {link.text}
            </a>
          )}
        </p>
      )}
    </>
  );
}

export function AnnouncementPopupPreview({ announcement }: { announcement: Content }) {
  const titleId = useId();
  return (
    <div className={`${s.dialog} ${s.inline}`} data-tone={announcement.tone} role="group" aria-labelledby={titleId}>
      <PopupContent announcement={announcement} titleId={titleId} level={3} preview />
      <div className={s.actions} aria-hidden="true">
        <span className={btn.primary}>Close</span>
      </div>
    </div>
  );
}

type Props = {
  announcement: Content & Pick<PublicAnnouncement, 'showOnce'>;
  storageKey: string;
};

export function AnnouncementPopup({ announcement: a, storageKey }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || (a.showOnce && seen(storageKey)) || typeof dialog.showModal !== 'function') return;
    return afterLoadAndIdle(() => {
      if (!dialog.isConnected || dialog.open) return;
      dialog.showModal();
      closeRef.current?.focus();
    });
  }, [a.showOnce, storageKey]);

  return (
    <dialog ref={ref} className={s.dialog} aria-labelledby={titleId} data-tone={a.tone} onClose={() => a.showOnce && markSeen(storageKey)}>
      <PopupContent announcement={a} titleId={titleId} />
      <form method="dialog" className={s.actions}>
        <button ref={closeRef} type="submit" className={btn.primary}>
          Close
        </button>
      </form>
    </dialog>
  );
}
