'use client';

import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { ConfirmDialog, type ReasonField } from '@/components/ui/confirm-dialog';
import { IconButton } from '@/components/ui/icon-button';
import { RowActions } from '@/components/ui/row-actions';
import { call } from '@/app/(dash)/pods/[name]/_components/pod-api';
import s from '../ops.module.css';

/** The services' rules: notes 3–500 (requiredNote), the limit reason 3–200 and the limit 0–100 (setPodLimit). */
const NOTE = { min: 3, max: 500, required: true } as const;
const BAN_REASON: ReasonField = { label: 'Reason (sent to the user)', hint: 'Required, 3 to 500 characters. They get it by email with how to appeal.', ...NOTE };
const UNBAN_REASON: ReasonField = { label: 'Reason (kept in the audit log)', hint: 'Required, 3 to 500 characters.', ...NOTE };
const DELETE_REASON: ReasonField = { label: 'Reason (kept in the audit log)', hint: 'Required, 3 to 500 characters. The log keeps 30 days.', ...NOTE };
export const LIMIT_MAX = 100;
const LIMIT_REASON_MIN = 3;
const LIMIT_REASON_MAX = 200;

export type LimitTarget = { id: number; login: string; podLimit: number | null; pods: number; defaultLimit: number };

type Ctx = { target: LimitTarget | null; open: (t: LimitTarget, opener: HTMLElement) => void; close: () => void };
const LimitCtx = createContext<Ctx | null>(null);
const PANEL_ID = 'limit-panel';

/**
 * Holds which user's pod limit is being changed ("Change pod limit for @user" under the table).
 * Wrap the table and <LimitPanel/> in it.
 */
export function LimitEditor({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<LimitTarget | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const ctx: Ctx = {
    target,
    open: (t, el) => {
      opener.current = el;
      setTarget(t);
    },
    close: () => {
      setTarget(null);
      const el = opener.current;
      if (el?.isConnected) requestAnimationFrame(() => el.focus());
    },
  };
  return <LimitCtx.Provider value={ctx}>{children}</LimitCtx.Provider>;
}

/** Parses the limit box: '' = the default (null), else a whole number 0–100. */
export function parseLimit(raw: string): { ok: true; limit: number | null } | { ok: false } {
  const t = raw.trim();
  if (t === '') return { ok: true, limit: null };
  if (!/^[0-9]{1,3}$/.test(t) || Number(t) > LIMIT_MAX) return { ok: false };
  return { ok: true, limit: Number(t) };
}

/** The pod limit form for the chosen user; nothing while no one is chosen. Focus moves into it when it opens. */
export function LimitPanel() {
  const ctx = useContext(LimitCtx);
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [limit, setLimit] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<{ field: 'limit' | 'reason' | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const t = ctx?.target ?? null;

  useEffect(() => {
    if (!t) return;
    setLimit(t.podLimit === null ? '' : String(t.podLimit));
    setReason('');
    setError(null);
    setSaved('');
    input.current?.focus();
  }, [t]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!t || !ctx) return;
    const parsed = parseLimit(limit);
    if (!parsed.ok) {
      setError({ field: 'limit', text: `Enter a whole number from 0 to ${LIMIT_MAX}, or leave it empty for the default.` });
      return;
    }
    const why = reason.trim();
    if (why.length < LIMIT_REASON_MIN || why.length > LIMIT_REASON_MAX) {
      setError({ field: 'reason', text: `Give a reason of ${LIMIT_REASON_MIN} to ${LIMIT_REASON_MAX} characters.` });
      return;
    }
    setBusy(true);
    setError(null);
    const r = await call(`/api/admin/users/${t.id}/limit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ limit: parsed.limit, reason: why }) });
    setBusy(false);
    if (!r.ok) {
      setError({ field: null, text: r.error });
      return;
    }
    setSaved(`Pod limit for @${t.login} saved.`);
    ctx.close();
    router.refresh();
  };

  return (
    <>
      <p className={s.ok} role="status">
        {saved}
      </p>
      {t && ctx && (
        <form id={PANEL_ID} className={s.panel} aria-labelledby={`${id}-h`} onSubmit={(e) => void submit(e)} noValidate>
          <div className={s.panelHead}>
            <h2 id={`${id}-h`} className={s.h3}>
              Change pod limit for @{t.login}
            </h2>
          </div>
          <div className={`${s.panelBody}`}>
            <div className={s.formRow}>
              <div className={`${s.field} ${s.fieldNarrow}`}>
                <label htmlFor={`${id}-limit`} className={s.label}>
                  New limit
                </label>
                <input
                  ref={input}
                  id={`${id}-limit`}
                  className={s.input}
                  inputMode="numeric"
                  autoComplete="off"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                  maxLength={3}
                  aria-invalid={error?.field === 'limit' || undefined}
                  aria-describedby={`${id}-limit-h${error?.field === 'limit' ? ` ${id}-err` : ''}`}
                  disabled={busy}
                />
              </div>
              <div className={s.field}>
                <label htmlFor={`${id}-why`} className={s.label}>
                  Reason
                </label>
                <input
                  id={`${id}-why`}
                  className={s.input}
                  autoComplete="off"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={LIMIT_REASON_MAX}
                  aria-invalid={error?.field === 'reason' || undefined}
                  aria-describedby={`${id}-why-h${error?.field === 'reason' ? ` ${id}-err` : ''}`}
                  disabled={busy}
                />
              </div>
            </div>
            <p id={`${id}-limit-h`} className={s.hint}>
              0 to {LIMIT_MAX}. Leave it empty for the default of {t.defaultLimit}. They have {t.pods === 1 ? '1 pod' : `${t.pods} pods`} now; a lower limit only stops new claims.
            </p>
            <p id={`${id}-why-h`} className={s.hint}>
              Required, 3 to 200 characters. Kept in the audit log.
            </p>
            {error && (
              <p id={`${id}-err`} className={s.err} role="alert">
                {error.text}
              </p>
            )}
          </div>
          <div className={s.panelFoot}>
            <button type="submit" className={`${btn.primary} ${btn.sm}`} disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Saving…' : 'Save limit'}
            </button>
            <button type="button" className={`${btn.ghost} ${btn.sm}`} onClick={() => ctx.close()} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </>
  );
}

type Kind = 'ban' | 'unban' | 'delete';
type RowProps = { user: LimitTarget & { banned: boolean } };

/**
 * One user's row actions as icon buttons (each named in full, "Ban @alice", with a short tooltip): Change limit (opens
 * the panel), Ban or Lift ban, and Delete for an account with no pods that isn't banned. Nothing here changes who is an
 * admin: that is set in the database by the owner only.
 */
export function UserActions({ user }: RowProps) {
  const ctx = useContext(LimitCtx);
  const router = useRouter();
  const [open, setOpen] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const who = `@${user.login}`;
  const editing = ctx?.target?.id === user.id;

  const run = async (kind: Kind, note: string) => {
    setBusy(true);
    setError(null);
    const r = await call(`/api/admin/users/${user.id}/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note }) });
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setOpen(null);
    setDone(kind === 'ban' ? `${who} banned.` : kind === 'unban' ? `Ban on ${who} lifted.` : `${who} deleted.`);
    router.refresh();
  };
  const close = () => {
    setOpen(null);
    setError(null);
  };

  return (
    <>
      <RowActions label={`Actions for ${who}`}>
        <IconButton
          icon="sliders"
          label={`Change limit for ${who}`}
          tip="Change limit"
          aria-expanded={editing}
          aria-controls={editing ? PANEL_ID : undefined}
          onClick={(e) => (editing ? ctx?.close() : ctx?.open(user, e.currentTarget))}
        />
        {user.banned ? (
          <IconButton icon="unlock" label={`Lift ban on ${who}`} tip="Lift ban" onClick={() => setOpen('unban')} />
        ) : (
          <IconButton icon="ban" label={`Ban ${who}`} tip="Ban" tone="danger" onClick={() => setOpen('ban')} />
        )}
        {user.pods === 0 && !user.banned && <IconButton icon="trash" label={`Delete ${who}`} tip="Delete" tone="danger" onClick={() => setOpen('delete')} />}
      </RowActions>
      {user.pods === 0 && user.banned && <span className={`${s.cellSub} ${s.wrapText}`}>To delete, lift the ban first, with a reason.</span>}
      <span className="sr-only" role="status">
        {done}
      </span>
      <ConfirmDialog
        open={open === 'ban'}
        title={`Ban ${who}?`}
        confirmLabel={`Ban ${who}`}
        destructive
        reason={BAN_REASON}
        typedConfirm={user.login}
        typedLabel={`Type ${user.login} to confirm the ban`}
        busy={busy}
        error={error}
        onConfirm={(note) => void run('ban', note)}
        onCancel={close}
      >
        {user.pods === 0
          ? 'They can’t claim pods while banned. They get one email with the reason and how to appeal.'
          : `Takes down ${user.pods === 1 ? 'their pod' : `all ${user.pods} of their pods`} at once and removes the DNS records. They get one email with the reason and how to appeal.`}
      </ConfirmDialog>
      <ConfirmDialog
        open={open === 'unban'}
        title={`Lift the ban on ${who}?`}
        confirmLabel="Lift ban"
        reason={UNBAN_REASON}
        busy={busy}
        error={error}
        onConfirm={(note) => void run('unban', note)}
        onCancel={close}
      >
        They can sign in and claim again. Their pods stay taken down until you restore or release each one on Pods.
      </ConfirmDialog>
      <ConfirmDialog
        open={open === 'delete'}
        title={`Delete ${who}?`}
        confirmLabel={`Delete ${who}`}
        destructive
        reason={DELETE_REASON}
        typedConfirm={user.login}
        typedLabel={`Type ${user.login} to confirm`}
        busy={busy}
        error={error}
        onConfirm={(note) => void run('delete', note)}
        onCancel={close}
      >
        Deletes their account and any open name requests. They have no pods. This can’t be undone; they can sign up again later.
      </ConfirmDialog>
    </>
  );
}
