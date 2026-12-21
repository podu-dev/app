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
    // Storage blocked (private window): the popup may show again next visit. Harmless.
  }
}

/**
 * Runs `fn` once the page has loaded and the browser has a quiet moment (at most 2 s after load), so opening the popup
 * (a modal: the whole page goes inert and is restyled) never lands in the same busy stretch as the first paint and
 * hydration. Returns a cleanup that cancels it.
 */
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

/** The popup's words: kicker, title, text and link. Shared by the real popup and the admin form's preview. */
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
            // The preview draws the link but never follows it: leaving would lose what the admin typed.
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

/**
 * The popup drawn in the page for the admin form's preview: the same box and words, never a modal. Its Close button is
 * a picture of one (hidden from screen readers), so the preview has nothing to press.
 */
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
  /** The browser storage key that marks a show-once popup as closed (changes when the message is edited). */
  storageKey: string;
};

/**
 * The announcement popup: a native modal <dialog> (focus moves to Close, Escape closes, the page behind is inert) that opens
 * after load when the browser is idle. A show-once popup is remembered in this browser when closed; any other opens on
 * every page load. Everything is rendered as text.
 */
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
      // showModal focuses the first focusable element (the link, if any); the Close button is the safe first stop.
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
