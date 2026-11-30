'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import btn from '@/components/button.module.css';
import s from './confirm-dialog.module.css';

type Props = {
  open: boolean;
  title: string;
  children?: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  typedConfirm?: string;
  typedLabel?: string;
  busy?: boolean;
  error?: string | null;
  reason?: ReasonField;
  onConfirm?: (reason: string) => void;
  onCancel: () => void;
  formId?: string;
};

export type ReasonField = { label: string; hint?: string; required?: boolean; min?: number; max?: number };

export function reasonOk(field: ReasonField | undefined, text: string): boolean {
  if (!field) return true;
  const n = text.trim().length;
  if (n === 0) return !field.required;
  return n >= (field.min ?? 1) && n <= (field.max ?? Infinity);
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
