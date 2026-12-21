'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import btn from '@/components/button.module.css';
import s from './confirm-dialog.module.css';

type Props = {
  open: boolean;
  /** The question, naming the thing: "Release alice-blog?". Also the dialog's accessible name. */
  title: string;
  /** What happens, in plain words. Also the dialog's description. */
  children?: React.ReactNode;
  /** The action, with the same words as the button that opened it: "Release alice-blog". */
  confirmLabel: string;
  cancelLabel?: string;
  /** Red confirm button; focus starts on Cancel so Enter never destroys by accident. */
  destructive?: boolean;
  /** Typed confirmation: the confirm button stays disabled until this exact text is typed (e.g. the login). */
  typedConfirm?: string;
  /** Label of the typed-confirm box; default "Type <text> to confirm". */
  typedLabel?: string;
  /** While the action runs: buttons disabled, Escape and the scrim do nothing. */
  busy?: boolean;
  /** An error from the last attempt, shown in the dialog and announced. */
  error?: string | null;
  /**
   * A note typed in the dialog (an admin's reason): a labelled text box; with `required`, Confirm stays disabled until
   * it has `min` characters (trimmed). onConfirm receives the trimmed text.
   */
  reason?: ReasonField;
  onConfirm?: (reason: string) => void;
  onCancel: () => void;
  /** Make Confirm submit this form (by id) instead of calling onConfirm: for server actions. */
  formId?: string;
};

export type ReasonField = { label: string; hint?: string; required?: boolean; min?: number; max?: number };

/** Whether a typed reason is acceptable: optional and empty, or within min–max characters once trimmed. */
export function reasonOk(field: ReasonField | undefined, text: string): boolean {
  if (!field) return true;
  const n = text.trim().length;
  if (n === 0) return !field.required;
  return n >= (field.min ?? 1) && n <= (field.max ?? Infinity);
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The confirm pattern: an accessible modal. It is labelled
 * by its title and described by its text; focus moves in (Cancel for destructive actions, the box when typing is
 * needed), Tab stays inside, Escape or a press on the scrim cancels, and focus returns to the opener on close. The page
 * behind is inert while it is open.
 */
export function ConfirmDialog(props: Props) {
  if (!props.open || typeof document === 'undefined') return null;
  return createPortal(<DialogBody {...props} />, document.body);
}

function DialogBody({
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive,
  typedConfirm,
  typedLabel,
  busy,
  error,
  reason,
  onConfirm,
  onCancel,
  formId,
}: Props) {
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const typed = useRef<HTMLInputElement>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [why, setWhy] = useState('');
  const matches = (typedConfirm === undefined || text.trim() === typedConfirm) && reasonOk(reason, why);

  // Open: remember the opener, make the page inert, move focus in. Close: undo it all and return focus.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const host = dialog.current?.closest('[data-confirm-scrim]') ?? null;
    const others = [...document.body.children].filter((el) => el !== host && !el.hasAttribute('inert')) as HTMLElement[];
    others.forEach((el) => el.setAttribute('inert', ''));
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    (note.current ?? typed.current ?? (destructive ? cancel.current : confirm.current) ?? dialog.current)?.focus();
    return () => {
      others.forEach((el) => el.removeAttribute('inert'));
      document.body.style.overflow = overflow;
      if (opener && opener.isConnected) opener.focus();
    };
    // Runs once per opening; the inputs above don't change while open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (!busy) onCancel();
      return;
    }
    if (e.key !== 'Tab' || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === dialog.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const titleId = `${id}-title`;
  const descId = children ? `${id}-desc` : undefined;
  return (
    <div
      className={s.scrim}
      data-confirm-scrim=""
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={dialog}
        className={s.dialog}
        role={destructive ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className={s.body}>
          <h2 id={titleId} className={s.title}>
            {title}
          </h2>
          {children && (
            <div id={descId} className={s.desc}>
              {children}
            </div>
          )}
          {reason && (
            <div className={s.field}>
              <label htmlFor={`${id}-reason`} className={s.label}>
                {reason.label}
              </label>
              <textarea
                ref={note}
                id={`${id}-reason`}
                className={`${s.input} ${s.textarea}`}
                value={why}
                onChange={(e) => setWhy(e.target.value)}
                maxLength={reason.max}
                required={reason.required}
                aria-describedby={reason.hint ? `${id}-reason-hint` : undefined}
                disabled={busy}
              />
              {reason.hint && (
                <p id={`${id}-reason-hint`} className={s.hint}>
                  {reason.hint}
                </p>
              )}
            </div>
          )}
          {typedConfirm !== undefined && (
            <div className={s.field}>
              <label htmlFor={`${id}-typed`} className={s.label}>
                {typedLabel ?? `Type ${typedConfirm} to confirm`}
              </label>
              <input
                ref={typed}
                id={`${id}-typed`}
                className={s.input}
                value={text}
                onChange={(e) => setText(e.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                disabled={busy}
              />
            </div>
          )}
          {error && (
            <p className={s.error} role="alert">
              {error}
            </p>
          )}
        </div>
        <div className={s.foot}>
          <button ref={cancel} type="button" className={btn.ghost} onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            ref={confirm}
            type={formId ? 'submit' : 'button'}
            form={formId}
            className={destructive ? btn.dangerFill : btn.primary}
            onClick={formId ? undefined : () => onConfirm?.(why.trim())}
            disabled={!matches || busy}
            aria-busy={busy || undefined}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
