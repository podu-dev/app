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

/** A form error that belongs to one field (its box gets aria-invalid, the message sits under it) or to the whole form. */
export type FormError = { field: string | null; message: string } | null;

/** aria-describedby for a field: its hint, then its error when it has one. */
export const describedBy = (id: string, hint: boolean, error: FormError) =>
  [hint && `${id}-hint`, error?.field === id && `${id}-err`].filter(Boolean).join(' ') || undefined;

export const invalid = (id: string, error: FormError) => (error?.field === id ? true : undefined);

/** The reason rule the request services apply, with their message. */
export function reasonProblem(raw: string): string | null {
  const n = raw.trim().length;
  return n < REQUEST_REASON_MIN || n > REQUEST_REASON_MAX ? `Tell us why in ${REQUEST_REASON_MIN} to ${REQUEST_REASON_MAX} characters.` : null;
}

/** A labelled field with its hint and its error line. */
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

/** A select in the design's box with its chevron. */
export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={s.select}>
      <select {...props} className={s.selectEl} />
    </span>
  );
}

/** The reason hint on a name request: names are approved unless tied to a brand. */
export const NAME_REASON_HINT = "We approve unless the name is tied to a brand you don't own.";
/** The reason hint on an email (MX) or nameserver (NS) request. */
export const RECORD_REASON_HINT = "Tell us what you'll use it for. A person reads every request.";

/** The "What will you use it for?" line every request carries (10–500 characters), with the form's own hint. */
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

/**
 * The panel foot: Send request and Cancel. While requests are closed (early access for NS/name, banned) the button is disabled and the
 * reason under it says why; an admin testing a type that is still closed sees that the request is real.
 */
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

/** After a request was stored (201): the confirmation, with a link to its row in Requests. Focus moves to the heading. */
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
          {/* A full load, so the row is the :target and gets its highlight (a client navigation doesn't set :target). */}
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
