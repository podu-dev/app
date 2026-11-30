'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import btn from '@/components/button.module.css';
import { Badge } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { Icon } from '@/components/ui/icon';
import { pageCss } from '@/components/ui/page';
import type { RequestAvailability } from '@/lib/requests/availability';
import { REQUEST_REASON_MAX, REQUEST_REASON_MIN } from '@/lib/requests/constants';
import s from './new-request.module.css';

export type FormError = { field: string | null; message: string } | null;

export const describedBy = (id: string, hint: boolean, error: FormError) =>
  [hint && `${id}-hint`, error?.field === id && `${id}-err`].filter(Boolean).join(' ') || undefined;

export const invalid = (id: string, error: FormError) => (error?.field === id ? true : undefined);

export function reasonProblem(raw: string): string | null {
  const n = raw.trim().length;
  return n < REQUEST_REASON_MIN || n > REQUEST_REASON_MAX ? `Tell us why in ${REQUEST_REASON_MIN} to ${REQUEST_REASON_MAX} characters.` : null;
}

export function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: React.ReactNode; error: FormError; children: React.ReactNode }) {
  return (
    <div className={s.field}>
      <label htmlFor={id} className={s.label}>
        {label}
      </label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className={s.hint}>
          {hint}
        </p>
      )}
      {error?.field === id && (
        <p id={`${id}-err`} className={s.err} role="alert">
          <Icon name="alert" small />
          <span>{error.message}</span>
        </p>
      )}
    </div>
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={s.select}>
      <select {...props} className={s.selectEl} />
    </span>
  );
}

export const NAME_REASON_HINT = "We approve unless the name is tied to a brand you don't own.";
export const RECORD_REASON_HINT = "Tell us what you'll use it for. A person reads every request.";

export function ReasonField({
  id,
  value,
  onChange,
  error,
  placeholder,
  hint,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  error: FormError;
  placeholder: string;
  hint: string;
  disabled?: boolean;
}) {
  return (
    <Field id={id} label="What will you use it for?" hint={`${REQUEST_REASON_MIN} to ${REQUEST_REASON_MAX} characters. ${hint}`} error={error}>
      <textarea
        id={id}
        className={s.textarea}
        rows={2}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={REQUEST_REASON_MAX}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={invalid(id, error)}
        aria-describedby={describedBy(id, true, error)}
      />
    </Field>
  );
}

export function FormFoot({ busy, availability, adminTest, formError, extra }: { busy: boolean; availability: RequestAvailability; adminTest: boolean; formError: FormError; extra?: React.ReactNode }) {
  const errRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (formError && formError.field === null) errRef.current?.focus();
  }, [formError]);
  const closed = availability.kind !== 'open';
  return (
    <>
      <div className={`${pageCss.panelFoot} ${s.foot}`}>
        {formError && formError.field === null && (
          <p ref={errRef} tabIndex={-1} className={`${s.err} ${s.full}`} role="alert">
            <Icon name="alert" small />
            <span>{formError.message}</span>
          </p>
        )}
        <button type="submit" className={btn.primary} disabled={closed || busy} aria-busy={busy || undefined} aria-describedby={closed ? 'req-closed' : undefined}>
          {busy ? 'Sending…' : 'Send request'}
        </button>
        <Link href="/requests" className={btn.ghost}>
          Cancel
        </Link>
        {closed && (
          <p id="req-closed" className={s.block}>
            <Icon name="lock" small />
            <span>{availability.reason}</span>
          </p>
        )}
        {extra}
      </div>
      {adminTest && (
        <div className={pageCss.panelFootQuiet}>
          <Badge tone="outline">Admin</Badge>
          <span className={s.adminText}>This request type opens to everyone on launch day. As an admin you can send one now to test. It is real.</span>
        </div>
      )}
    </>
  );
}

export function SentPanel({ what, anchor, onAgain }: { what: React.ReactNode; anchor: string; onAgain: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className={pageCss.panel}>
      <div className={pageCss.panelBody}>
        <h2 ref={heading} tabIndex={-1} className={`${pageCss.sectionTitle} ${s.sentTitle}`}>
          Request sent
        </h2>
        <Callout tone="ok" role="status">
          {what} We check it by hand, usually within a day, and email you the decision.
        </Callout>
        <div className={pageCss.actions}>
          <a href={`/requests#${anchor}`} className={btn.primary}>
            See the request
          </a>
          <button type="button" className={btn.ghost} onClick={onAgain}>
            Send another request
          </button>
        </div>
      </div>
    </div>
  );
}
