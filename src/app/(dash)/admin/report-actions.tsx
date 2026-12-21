'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { ConfirmDialog, type ReasonField } from '@/components/ui/confirm-dialog';
import { RowActions } from '@/components/ui/row-actions';
import { call } from '@/app/(dash)/pods/[name]/_components/pod-api';
import s from './ops.module.css';

/** The services' rule (requiredNote in src/lib/admin/common.ts): 3–500 characters. */
const NOTE = { min: 3, max: 500 } as const;
const TAKEDOWN_REASON: ReasonField = { label: 'Reason (sent to the owner)', hint: 'Required, 3 to 500 characters. The owner gets it by email.', required: true, ...NOTE };
const DISMISS_REASON: ReasonField = { label: 'Note (kept with the report)', hint: 'Required, 3 to 500 characters. Podu Desk gets it too.', required: true, ...NOTE };

type Kind = 'takedown' | 'ban' | 'dismiss';
type Props = {
  reportId: number;
  podName: string;
  /** A pod with this name exists and can still be taken down. */
  canTakeDown: boolean;
  /** The owner's login, for "Take down and ban" (detail page only). */
  banOwner?: string;
  /** row: grouped at the end of a table row (no wrapping). panel: a wrapping row of buttons in a panel foot. */
  layout?: 'row' | 'panel';
};

const DONE: Record<Kind, string> = {
  takedown: 'Taken down. The owner is emailed and Podu Desk gets the decision.',
  ban: 'Taken down and the owner banned. Podu Desk gets the decision.',
  dismiss: 'Dismissed. Podu Desk gets the note.',
};

/**
 * Take down / Dismiss for one open report. Each opens a confirm dialog that
 * needs a reason; the existing admin APIs audit the decision and queue the desk status call. The page refreshes after.
 */
export function ReportActions({ reportId, podName, canTakeDown, banOwner, layout = 'row' }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Kind | null>(null);
  const addr = `${podName}.podu.dev`;

  const run = async (kind: Kind, note: string) => {
    setBusy(true);
    setError(null);
    const base = `/api/admin/reports/${reportId}`;
    const body = kind === 'dismiss' ? { note } : { note, ban: kind === 'ban' };
    const r = await call(`${base}/${kind === 'dismiss' ? 'dismiss' : 'takedown'}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setOpen(null);
    setDone(kind);
    router.refresh();
  };

  const close = () => {
    setOpen(null);
    setError(null);
  };

  const label = `Decision on the report about ${addr}`;
  const buttons = (
    <>
      {canTakeDown && (
        <button type="button" className={`${btn.danger} ${btn.sm}`} onClick={() => setOpen('takedown')}>
          Take down
        </button>
      )}
      {canTakeDown && banOwner && (
        <button type="button" className={`${btn.danger} ${btn.sm}`} onClick={() => setOpen('ban')}>
          Take down and ban
        </button>
      )}
      <button type="button" className={`${btn.ghost} ${btn.sm}`} onClick={() => setOpen('dismiss')}>
        Dismiss
      </button>
    </>
  );
  return (
    <>
      {layout === 'row' ? (
        <RowActions label={label}>{buttons}</RowActions>
      ) : (
        <div className={s.actionsRow} role="group" aria-label={label}>
          {buttons}
        </div>
      )}
      <p className={s.ok} role="status">
        {done ? DONE[done] : ''}
      </p>
      <ConfirmDialog
        open={open === 'takedown'}
        title={`Take down ${addr}?`}
        confirmLabel={`Take down ${podName}`}
        destructive
        reason={TAKEDOWN_REASON}
        busy={busy}
        error={error}
        onConfirm={(note) => void run('takedown', note)}
        onCancel={close}
      >
        The pod goes offline at once, its DNS records are removed and the owner is emailed. Every open report about it is closed.
      </ConfirmDialog>
      <ConfirmDialog
        open={open === 'ban'}
        title={`Take down ${addr} and ban @${banOwner}?`}
        confirmLabel={`Take down and ban @${banOwner}`}
        destructive
        reason={TAKEDOWN_REASON}
        typedConfirm={banOwner}
        typedLabel={`Type ${banOwner} to confirm the ban`}
        busy={busy}
        error={error}
        onConfirm={(note) => void run('ban', note)}
        onCancel={close}
      >
        Also bans the owner and takes down every pod they have. They get one email with the reason and how to appeal.
      </ConfirmDialog>
      <ConfirmDialog
        open={open === 'dismiss'}
        title={`Dismiss the report about ${addr}?`}
        confirmLabel="Dismiss report"
        reason={DISMISS_REASON}
        busy={busy}
        error={error}
        onConfirm={(note) => void run('dismiss', note)}
        onCancel={close}
      >
        The pod stays as it is. The report is closed with your note.
      </ConfirmDialog>
    </>
  );
}
