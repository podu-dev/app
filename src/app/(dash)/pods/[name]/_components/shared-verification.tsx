'use client';

import { useId, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import field from '@/components/field.module.css';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { MyPod } from '@/lib/pods/queries';
import { SHARED_TXT_PER_POD, SHARED_TXT_TTL_DAYS, SHARED_TXT_VALUE_MAX, sharedPreset } from '@/lib/pods/shared-presets';
import { addSharedTxt, removeSharedTxt } from './pod-api';
import { claimedOn } from './pod-view';
import { useRemoveConfirm } from './use-remove-confirm';
import s from './pod.module.css';

type SharedTxtEntry = MyPod['sharedTxt'][number];

const VERCEL = sharedPreset('vercel')!;
export const SHARED_ADDED = `Added. Vercel can check it now. We remove it after ${SHARED_TXT_TTL_DAYS} days.`;
export const SHARED_PENDING = 'Saved. It will appear in DNS shortly.';
export const SHARED_REMOVED = 'Removed.';
export const SHARED_REMOVE_PENDING = 'Removal is on its way. It leaves DNS shortly.';
export const SHARED_FULL = `A pod can have ${SHARED_TXT_PER_POD} ${VERCEL.title} verification values at a time. Remove one first.`;

/**
 * Host verification for one pod (CNAME or A): Vercel checks a TXT value at `_vercel.podu.dev`, which no pod owns.
 * The user ticks the box and pastes the value; Podu publishes it there only if the domain in it is this pod's. The
 * user never types `_vercel`. Lists the pod's live values with when each is removed, each with a Remove button that asks
 * first (the value is live in DNS).
 */
export function SharedVerification({ name, entries }: { name: string; entries: SharedTxtEntry[] }) {
  const id = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'add' | number | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const removal = useRemoveConfirm<SharedTxtEntry>();
  const full = entries.length >= SHARED_TXT_PER_POD;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice('');
    // The same check the API makes, with its messages: the value's domain must be this pod or a name under it.
    const parsed = VERCEL.parse(value, name);
    if (!parsed.ok) return setError(parsed.error);
    setError('');
    setBusy('add');
    const r = await addSharedTxt(name, VERCEL.id, value.trim());
    setBusy(null);
    if (!r.ok) return setError(r.error);
    setNotice(r.status === 202 ? SHARED_PENDING : SHARED_ADDED);
    setValue('');
    setOpen(false);
    router.refresh();
  };

  const remove = async () => {
    const entry = removal.item;
    if (!entry) return;
    removal.setError('');
    setBusy(entry.id);
    const r = await removeSharedTxt(name, entry.id);
    setBusy(null);
    if (!r.ok) return removal.setError(r.error);
    removal.done();
    setNotice(r.status === 202 ? SHARED_REMOVE_PENDING : SHARED_REMOVED);
    router.refresh();
  };

  const describedBy = `${id}-hint${error ? ` ${id}-err` : ''}`;
  return (
    <section className={s.stack} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className={s.h3}>
        Host verification
      </h3>
      {entries.length > 0 && (
        <ul className={s.list} aria-label={`Verification values for ${name}.podu.dev`}>
          {entries.map((entry) => (
            <li key={entry.id} className={s.item}>
              <span className={s.itemText}>
                <span>
                  <span className={s.kbd}>TXT</span> <span className={s.mono}>{entry.name}</span>
                </span>
                <span className={s.itemValue}>{entry.value}</span>
                <span className={s.small}>
                  Removed on <time dateTime={entry.expiresAt}>{claimedOn(entry.expiresAt)}</time>
                </span>
              </span>
              <button
                type="button"
                className={btn.link}
                disabled={busy !== null}
                onClick={(e) => {
                  setNotice('');
                  setError('');
                  removal.ask(entry, e.currentTarget);
                }}
                aria-label={`Remove ${entry.value}`}
              >
                {busy === entry.id ? 'Removing…' : 'Remove'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <p className={field.hint}>{SHARED_FULL}</p>
      ) : (
        <label className={s.check}>
          <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} aria-controls={open ? `${id}-form` : undefined} />
          <span>Vercel asks for a TXT record on _vercel.podu.dev</span>
        </label>
      )}
      {open && !full && (
        <form id={`${id}-form`} className={s.form} onSubmit={(e) => void submit(e)} noValidate aria-label="Add a Vercel verification value">
          <div>
            <label className={field.label} htmlFor={`${id}-value`}>
              Value Vercel shows
            </label>
            <input
              id={`${id}-value`}
              className={`${field.input} ${s.mono}`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              maxLength={SHARED_TXT_VALUE_MAX + 1}
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy}
            />
            <p id={`${id}-hint`} className={field.hint}>
              Paste the value Vercel shows, like vc-domain-verify={name}.podu.dev,1a2b… We add it to _vercel.podu.dev for {SHARED_TXT_TTL_DAYS}{' '}
              days, long enough for Vercel to check it. It must name this pod.
            </p>
          </div>
          <div className={s.formActions}>
            <button type="submit" className={btn.primary} disabled={busy !== null}>
              {busy === 'add' ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p id={`${id}-err`} className={field.error} role="alert">
          {error}
        </p>
      )}
      <p ref={removal.statusLine} role="status" aria-live="polite" className={s.statusLine} tabIndex={-1}>
        {notice}
      </p>
      <ConfirmDialog
        open={removal.open}
        title={`Remove this ${VERCEL.title} verification value?`}
        confirmLabel="Remove value"
        destructive
        busy={busy !== null}
        error={removal.error}
        onConfirm={() => void remove()}
        onCancel={removal.cancel}
      >
        <span className={s.confirmText}>
          <span className={s.itemValue}>{removal.item?.value}</span>
          <span>
            It leaves _vercel.podu.dev within a few minutes. If {VERCEL.title} hasn&apos;t verified {name}.podu.dev yet, its check fails until you add
            the value again.
          </span>
        </span>
      </ConfirmDialog>
    </section>
  );
}
