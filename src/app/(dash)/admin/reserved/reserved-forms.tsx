'use client';

import { useId, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { ConfirmDialog, type ReasonField } from '@/components/ui/confirm-dialog';
import { call } from '@/app/(dash)/pods/[name]/_components/pod-api';
import { CATEGORY_LABEL } from './labels';
import s from '../ops.module.css';

const CATEGORIES = ['brand', 'platform', 'trust', 'country', 'offensive', 'generic'] as const;
const MATCHES = [
  { value: 'exact', label: 'Exact name only' },
  { value: 'token', label: 'Also as a hyphen part' },
  { value: 'substring', label: 'Anywhere in a name' },
] as const;
const NAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])$/;
const REASON_MIN = 3;
/** The service's limit for the stored reason (addOverride). */
const REASON_MAX = 200;
/** Removing needs a reason like the other admin actions (requiredNote, 3–500). */
const REMOVE_REASON: ReasonField = { label: 'Reason (kept in the audit log)', hint: 'Required, 3 to 500 characters.', min: 3, max: 500, required: true };

type Field = 'name' | 'reason' | null;

/**
 * Add an override: Reserve (with a category and match mode) or
 * Allow (lifts a built-in block for one exact name). Posts to the existing admin API, which audits it.
 */
export function AddOverride() {
  const id = useId();
  const router = useRouter();
  const [action, setAction] = useState<'add' | 'allow'>('add');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('brand');
  const [match, setMatch] = useState<(typeof MATCHES)[number]['value']>('token');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field: Field; text: string } | null>(null);
  const [done, setDone] = useState('');
  const max = REASON_MAX;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim().toLowerCase();
    if (!NAME_RE.test(n)) return setError({ field: 'name', text: 'Use 2–63 lowercase letters, numbers or hyphens, with no hyphen at the start or end.' });
    const why = reason.trim();
    if (why.length < REASON_MIN || why.length > max) return setError({ field: 'reason', text: `Give a reason of ${REASON_MIN} to ${max} characters.` });
    setBusy(true);
    setError(null);
    setDone('');
    const body = action === 'add' ? { name: n, action, category, match, reason: why } : { name: n, action, match: 'exact', reason: why };
    const r = await call('/api/admin/reserved', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) return setError({ field: null, text: r.error });
    setName('');
    setReason('');
    setDone(action === 'add' ? `${n} is reserved. The name check uses it within a minute.` : `${n} is allowed. The name check uses it within a minute.`);
    router.refresh();
  };

  const desc = (f: Exclude<Field, null>, hint?: string) => [hint, error?.field === f ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <form className={s.panel} aria-labelledby={`${id}-h`} onSubmit={(e) => void submit(e)} noValidate>
      <div className={s.panelHead}>
        <h2 id={`${id}-h`} className={s.h3}>
          Add a name
        </h2>
      </div>
      <div className={s.panelBody}>
        <div className={s.formRow}>
          <div className={s.field}>
            <label htmlFor={`${id}-action`} className={s.label}>
              Action
            </label>
            <select id={`${id}-action`} className={s.select} value={action} onChange={(e) => setAction(e.target.value as 'add' | 'allow')} disabled={busy}>
              <option value="add">Reserve: nobody can claim it</option>
              <option value="allow">Allow: lift a built-in block</option>
            </select>
          </div>
          <div className={s.field}>
            <label htmlFor={`${id}-name`} className={s.label}>
              Name
            </label>
            <input
              id={`${id}-name`}
              className={`${s.input} ${s.mono}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              maxLength={63}
              aria-invalid={error?.field === 'name' || undefined}
              aria-describedby={desc('name')}
              disabled={busy}
            />
          </div>
          {action === 'add' && (
            <>
              <div className={s.field}>
                <label htmlFor={`${id}-cat`} className={s.label}>
                  Category
                </label>
                <select id={`${id}-cat`} className={s.select} value={category} onChange={(e) => setCategory(e.target.value as (typeof CATEGORIES)[number])} disabled={busy}>
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABEL[c]}
                    </option>
                  ))}
                </select>
              </div>
              <div className={s.field}>
                <label htmlFor={`${id}-match`} className={s.label}>
                  Match
                </label>
                <select id={`${id}-match`} className={s.select} value={match} onChange={(e) => setMatch(e.target.value as (typeof MATCHES)[number]['value'])} disabled={busy}>
                  {MATCHES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </div>
        <div className={s.field}>
          <label htmlFor={`${id}-why`} className={s.label}>
            Reason
          </label>
          <input
            id={`${id}-why`}
            className={s.input}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            autoComplete="off"
            maxLength={max}
            aria-invalid={error?.field === 'reason' || undefined}
            aria-describedby={desc('reason', `${id}-why-h`)}
            disabled={busy}
          />
          <p id={`${id}-why-h`} className={s.hint}>
            {action === 'add'
              ? 'Kept with the name and in the audit log. Brand and trust names also block look-alikes; On request lets people ask for it.'
              : 'Kept with the name and in the audit log. Technical and offensive names can never be allowed.'}
          </p>
        </div>
        {error && (
          <p id={`${id}-err`} className={s.err} role="alert">
            {error.text}
          </p>
        )}
        <p className={s.ok} role="status">
          {done}
        </p>
      </div>
      <div className={s.panelFoot}>
        <button type="submit" className={`${btn.primary} ${btn.sm}`} disabled={busy} aria-busy={busy || undefined}>
          {busy ? 'Adding…' : action === 'add' ? 'Reserve name' : 'Allow name'}
        </button>
      </div>
    </form>
  );
}

/** Remove one override, after a confirm with a reason (it changes what anyone can claim). */
export function RemoveOverride({ name, action }: { name: string; action: 'add' | 'allow' }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (note: string) => {
    setBusy(true);
    setError(null);
    const r = await call(`/api/admin/reserved/${encodeURIComponent(name)}/remove`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note }) });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setOpen(false);
    router.refresh();
  };
  return (
    <>
      <button type="button" className={`${btn.ghost} ${btn.sm}`} onClick={() => setOpen(true)}>
        Remove<span className="sr-only"> {name}</span>
      </button>
      <ConfirmDialog
        open={open}
        title={`Remove the override for ${name}?`}
        confirmLabel={`Remove ${name}`}
        destructive
        reason={REMOVE_REASON}
        busy={busy}
        error={error}
        onConfirm={(note) => void run(note)}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
      >
        {action === 'add'
          ? 'The name goes back to the built-in rules: anyone may be able to claim it within a minute.'
          : 'The built-in block applies again within a minute. A pod that already has the name keeps it.'}
      </ConfirmDialog>
    </>
  );
}
