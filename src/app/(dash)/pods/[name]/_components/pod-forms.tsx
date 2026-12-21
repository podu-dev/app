'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import btn from '@/components/button.module.css';
import { Callout } from '@/components/ui/callout';
import field from '@/components/field.module.css';
import { mxValue, parseMxPriority } from '@/lib/pods/records';
import { checkProviderName, PROVIDER_MAX } from '@/lib/requests/mx-rules';
import { canonicalHost, validateMx, validateNameservers } from '@/lib/pods/validate';
import type { DkimCnameItem, MxItem } from './pod-view';
import { useRows } from './use-rows';
import s from './pod.module.css';

// Moves focus into a panel when it opens, so keyboard and screen reader users land in the form.
export const focusOnMount = (el: HTMLElement | null) => el?.focus();

export type Submit<T> = (value: T) => Promise<string | null>; // resolves to an error message, or null on success

export function ErrorLine({ id, error }: { id: string; error: string }) {
  return error ? (
    <p id={id} className={field.error} role="alert">
      {error}
    </p>
  ) : null;
}

export function Actions({ busy, label, busyLabel, onCancel }: { busy: boolean; label: string; busyLabel: string; onCancel: () => void }) {
  return (
    <div className={s.formActions}>
      <button type="submit" className={btn.primary} disabled={busy}>
        {busy ? busyLabel : label}
      </button>
      <button type="button" className={btn.secondary} onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

/** Hook for a panel's submit: tracks busy and the error line. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setError('');
    const err = await fn();
    setBusy(false);
    if (err) setError(err);
  };
  return { busy, error, setError, run };
}

/** The DKIM CNAME part of a PATCH body: left out when there is none. */
export const dkimPart = (dkimCname: readonly DkimCnameItem[] | undefined): { dkimCname?: DkimCnameItem[] } =>
  dkimCname?.length ? { dkimCname: [...dkimCname] } : {};


/** Shown before MX removal when the pod has email-auth records, which go with the MX records. */
export const MX_REMOVE_WARNING = 'Removing email also removes your email TXT records: SPF, DMARC, DKIM and names like _mta-sts.';

/**
 * The pod's approved MX records with one Remove button (removal needs no approval).
 * `onRemove` sends the pod's edit with `mx: []` through the normal PATCH path. When the pod has SPF, DMARC or DKIM
 * records (`emailAuth`), an explicit confirmation comes first; Keep sends nothing.
 */
export function MxRemove(props: { mx: MxItem[]; emailAuth: boolean; onRemove: () => Promise<string | null> }) {
  const id = useId();
  const { busy, error, run } = useSubmit();
  const [confirming, setConfirming] = useState(false);
  const removeButton = useRef<HTMLButtonElement>(null);
  const backToRemove = useRef(false);
  // After Keep, focus returns to the Remove button once it is back on screen.
  useEffect(() => {
    if (confirming || !backToRemove.current) return;
    backToRemove.current = false;
    removeButton.current?.focus();
  }, [confirming]);
  const keep = () => {
    backToRemove.current = true;
    setConfirming(false);
  };
  return (
    <div className={s.stack}>
      <ul className={s.list} aria-label="Current MX records">
        {props.mx.map((m) => (
          <li key={`${m.priority}-${m.host}`} className={s.item}>
            <span className={s.itemValue}>{mxValue(m)}</span>
          </li>
        ))}
      </ul>
      <p id={`${id}-hint`} className={field.hint}>
        Removing them takes effect at once and needs no approval. To get email records back later, send a new request.
      </p>
      <ErrorLine id={`${id}-err`} error={error} />
      {confirming ? (
        <div role="alertdialog" aria-labelledby={`${id}-ctitle`} aria-describedby={`${id}-cbody`} className={`${s.form} ${s.confirm}`}>
          <strong id={`${id}-ctitle`}>Remove email from this pod?</strong>
          <span id={`${id}-cbody`}>{MX_REMOVE_WARNING}</span>
          <div className={s.formActions}>
            <button type="button" className={btn.dangerFill} disabled={busy} onClick={() => void run(props.onRemove)}>
              {busy ? 'Removing…' : 'Remove email records'}
            </button>
            {/* Starts on the safe choice, so a stray Enter keeps the records. */}
            <button ref={focusOnMount} type="button" className={btn.secondary} onClick={keep}>
              Keep email
            </button>
          </div>
        </div>
      ) : (
        <div className={s.formActions}>
          <button
            ref={removeButton}
            type="button"
            className={btn.secondary}
            disabled={busy}
            onClick={() => (props.emailAuth ? setConfirming(true) : void run(props.onRemove))}
            aria-describedby={`${id}-hint`}
          >
            {busy ? 'Removing…' : 'Remove MX records'}
          </button>
        </div>
      )}
    </div>
  );
}

export const NS_MIN = 2;
export const NS_MAX = 6;
export const MX_MAX = 5;
const REASON_MIN = 10;
const REASON_MAX = 500;
/** Shown by the Email and Nameservers sections once a request is sent; it stays after the page refreshes. */
export const REQUEST_SENT = "Request sent. We'll email you when it's decided.";
const reasonProblem = (why: string) => {
  const n = why.trim().length;
  return n < REASON_MIN || n > REASON_MAX ? `Tell us why in ${REASON_MIN} to ${REASON_MAX} characters.` : null;
};

/** The confirmation a section shows once its request is sent; it takes focus, since the form it replaces is gone. */
export function RequestSentNote() {
  return (
    <div ref={focusOnMount} tabIndex={-1}>
      <Callout tone="ok" role="status">
        {REQUEST_SENT}
      </Callout>
    </div>
  );
}

function ReasonField(props: { id: string; value: string; onChange: (v: string) => void; placeholder: string; hint: string; error: string; describedBy: string }) {
  return (
    <div>
      <label className={field.label} htmlFor={`${props.id}-why`}>
        What do you need it for?
      </label>
      <textarea
        id={`${props.id}-why`}
        className={`${field.input} ${s.reason}`}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        rows={3}
        maxLength={REASON_MAX}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={props.describedBy}
      />
      <p id={`${props.id}-hint`} className={field.hint}>
        {props.hint}
      </p>
      <ErrorLine id={`${props.id}-err`} error={props.error} />
    </div>
  );
}

/**
 * Asks for the pod's own nameservers: 2–6 nameserver rows with add/remove, and a reason. The shared rules
 * run first (with the API's messages); then `onSend`, whose error shows inline. On success the section closes the form
 * and shows the confirmation (so a refresh can't swap it away).
 */
export function NsForm({ onSend, onCancel }: { onSend: Submit<{ nameservers: string[]; reason: string }>; onCancel: () => void }) {
  const id = useId();
  const { rows, setRow, add, remove, focusRef } = useRows(NS_MIN, '');
  const [why, setWhy] = useState('');
  const { busy, error, setError, run } = useSubmit();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Empty rows are left out; the rest are normalised before the shared check, as the API does.
    const nameservers = rows.map((r) => canonicalHost(r.value)).filter(Boolean);
    const checked = validateNameservers(nameservers);
    if (!checked.ok) return setError(checked.error);
    const whyError = reasonProblem(why);
    if (whyError) return setError(whyError);
    void run(() => onSend({ nameservers, reason: why.trim() }));
  };

  const describedBy = `${id}-hint${error ? ` ${id}-err` : ''}`;
  return (
    <form className={s.form} onSubmit={submit} noValidate aria-label="Request own nameservers">
      <fieldset className={s.set}>
        <legend className={s.setLegend}>Your nameservers (2 to 6)</legend>
        <ul className={s.list}>
          {rows.map((r, i) => (
            <li key={r.key} className={s.nsRow}>
              <label className="sr-only" htmlFor={`${id}-ns-${r.key}`}>
                Nameserver {i + 1}
              </label>
              <input
                ref={focusRef(r.key)}
                id={`${id}-ns-${r.key}`}
                className={`${field.input} ${s.mono}`}
                value={r.value}
                onChange={(e) => setRow(r.key, e.target.value)}
                placeholder={`ns${i + 1}.example.com`}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                maxLength={253}
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy}
              />
              {rows.length > NS_MIN && (
                <button type="button" className={btn.link} onClick={() => remove(i)} aria-label={`Remove nameserver ${i + 1}`}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {rows.length < NS_MAX && (
          <button type="button" className={`${btn.link} ${s.addRow}`} onClick={add}>
            Add nameserver
          </button>
        )}
      </fieldset>
      <ReasonField
        id={id}
        value={why}
        onChange={setWhy}
        placeholder="Email and several sub-names for my project"
        hint="10 to 500 characters. Once approved, NS replaces all other records on this pod and your provider answers for everything under it. Your pod keeps its records while we decide."
        error={error}
        describedBy={describedBy}
      />
      <Actions busy={busy} label="Send request" busyLabel="Sending…" onCancel={onCancel} />
    </form>
  );
}

/**
 * Asks for email (MX) records on an A-record pod (added only after a person checks the
 * request). 1–5 mail servers with priorities, the email provider and a reason. The shared rules run first (with the
 * API's messages); then `onSend`, whose error shows inline. On success the section shows the confirmation.
 */
export function MxRequestForm({ onSend, onCancel }: { onSend: Submit<{ mailServers: MxItem[]; provider: string; reason: string }>; onCancel: () => void }) {
  const id = useId();
  const { rows, setRow, add, remove, focusRef } = useRows(1, { priority: '10', host: '' });
  const [provider, setProvider] = useState('');
  const [why, setWhy] = useState('');
  const { busy, error, setError, run } = useSubmit();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Rows without a mail server are left out; the rest are normalised before the shared check, as the API does.
    const mailServers = rows.filter((r) => r.value.host.trim()).map((r) => ({ priority: parseMxPriority(r.value.priority), host: canonicalHost(r.value.host) }));
    const checked = validateMx(mailServers);
    if (!checked.ok) return setError(checked.error);
    const named = checkProviderName(provider);
    if (!named.ok) return setError(named.error);
    const whyError = reasonProblem(why);
    if (whyError) return setError(whyError);
    void run(() => onSend({ mailServers, provider: named.provider, reason: why.trim() }));
  };

  const describedBy = `${id}-hint${error ? ` ${id}-err` : ''}`;
  return (
    <form className={s.form} onSubmit={submit} noValidate aria-label="Request email (MX)">
      <fieldset className={s.set}>
        <legend className={s.setLegend}>Your mail servers (1 to {MX_MAX})</legend>
        <ul className={s.list}>
          {rows.map((r, i) => (
            <li key={r.key} className={s.mxRow}>
              <label className="sr-only" htmlFor={`${id}-prio-${r.key}`}>
                Priority {i + 1}
              </label>
              <input
                ref={focusRef(r.key)}
                id={`${id}-prio-${r.key}`}
                className={`${field.input} ${s.mono}`}
                value={r.value.priority}
                onChange={(e) => setRow(r.key, { ...r.value, priority: e.target.value })}
                inputMode="numeric"
                autoComplete="off"
                maxLength={5}
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy}
              />
              <label className="sr-only" htmlFor={`${id}-mx-${r.key}`}>
                Mail server {i + 1}
              </label>
              <input
                id={`${id}-mx-${r.key}`}
                className={`${field.input} ${s.mono}`}
                value={r.value.host}
                onChange={(e) => setRow(r.key, { ...r.value, host: e.target.value })}
                placeholder="mx.example.com"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                maxLength={253}
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy}
              />
              {rows.length > 1 && (
                <button type="button" className={btn.link} onClick={() => remove(i)} aria-label={`Remove mail server ${i + 1}`}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {rows.length < MX_MAX && (
          <button type="button" className={`${btn.link} ${s.addRow}`} onClick={add}>
            Add mail server
          </button>
        )}
      </fieldset>
      <div>
        <label className={field.label} htmlFor={`${id}-provider`}>
          Email provider
        </label>
        <input
          id={`${id}-provider`}
          className={field.input}
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          placeholder="Your mail provider"
          autoComplete="off"
          maxLength={PROVIDER_MAX}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
      </div>
      <ReasonField
        id={id}
        value={why}
        onChange={setWhy}
        placeholder="Team email for my project"
        hint="Mail goes to the lowest priority first. Each mail server is a host name, not an IP address. A person checks each request; your pod keeps its records while we decide. 10 to 500 characters."
        error={error}
        describedBy={describedBy}
      />
      <Actions busy={busy} label="Send request" busyLabel="Sending…" onCancel={onCancel} />
    </form>
  );
}
