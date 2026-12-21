'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { ConfirmDialog, type ReasonField } from '@/components/ui/confirm-dialog';
import { call } from '@/app/(dash)/pods/[name]/_components/pod-api';
import { ResyncButton } from '../../dns/resync-button';
import s from '../../ops.module.css';

/** The services' rule (requiredNote in src/lib/admin/common.ts): 3–500 characters. */
const NOTE = { min: 3, max: 500, required: true } as const;
const REASONS: Record<Kind, ReasonField> = {
  takedown: { label: 'Reason (sent to the owner)', hint: 'Required, 3 to 500 characters. The owner gets it by email.', ...NOTE },
  restore: { label: 'Reason (kept in the audit log)', hint: 'Required, 3 to 500 characters.', ...NOTE },
  release: { label: 'Reason (kept in the audit log)', hint: 'Required, 3 to 500 characters.', ...NOTE },
};

type Kind = 'takedown' | 'restore' | 'release';
type Props = { name: string; resync: boolean; takedown: boolean; restore: boolean; release: boolean };

const DONE: Record<Exclude<Kind, 'release'>, string> = {
  takedown: 'Taken down. Its records are being removed and the owner is emailed.',
  restore: 'Restored. Its records are going back into DNS.',
};

/**
 * The actions on an admin pod page, through the existing admin APIs (each audit-logged): Re-sync (no reason, it only
 * retries the owner's own records), Take down and Restore (a reason each), Release (a reason and the pod's name
 * typed). After a release the pod is gone, so the page goes back to the list with a note.
 */
export function PodActions({ name, resync, takedown, restore, release }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string>('');
  const addr = `${name}.podu.dev`;

  const run = async (kind: Kind, note: string) => {
    setBusy(true);
    setError(null);
    const r = await call(`/api/admin/pods/${encodeURIComponent(name)}/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note }) });
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setOpen(null);
    if (kind === 'release') {
      router.push(`/admin/pods?released=${encodeURIComponent(name)}`);
      return;
    }
    setDone(DONE[kind]);
    router.refresh();
  };
  const close = () => {
    setOpen(null);
    setError(null);
  };

  return (
    <div className={s.field}>
      <div className={s.actionsRow} role="group" aria-label={`Actions for ${addr}`}>
        {resync && <ResyncButton name={name} />}
        {takedown && (
          <button type="button" className={`${btn.danger} ${btn.sm}`} onClick={() => setOpen('takedown')}>
            Take down
          </button>
        )}
        {restore && (
          <button type="button" className={`${btn.secondary} ${btn.sm}`} onClick={() => setOpen('restore')}>
            Restore
          </button>
        )}
        {release && (
          <button type="button" className={`${btn.danger} ${btn.sm}`} onClick={() => setOpen('release')}>
            Release
          </button>
        )}
      </div>
      <p className={s.ok} role="status">
        {done}
      </p>
      <ConfirmDialog
        open={open === 'takedown'}
        title={`Take down ${addr}?`}
        confirmLabel={`Take down ${name}`}
        destructive
        reason={REASONS.takedown}
        busy={busy}
        error={error}
        onConfirm={(note) => void run('takedown', note)}
        onCancel={close}
      >
        The pod goes offline at once, its DNS records are removed and the owner is emailed your reason. Every open report about it is closed.
      </ConfirmDialog>
      <ConfirmDialog
        open={open === 'restore'}
        title={`Restore ${addr}?`}
        confirmLabel={`Restore ${name}`}
        reason={REASONS.restore}
        busy={busy}
        error={error}
        onConfirm={(note) => void run('restore', note)}
        onCancel={close}
      >
        Its records go back into DNS. A pod that was never pointed is reserved again with a fresh 14-day clock.
      </ConfirmDialog>
      <ConfirmDialog
        open={open === 'release'}
        title={`Release ${addr}?`}
        confirmLabel={`Release ${name}`}
        destructive
        reason={REASONS.release}
        typedConfirm={name}
        typedLabel={`Type ${name} to confirm`}
        busy={busy}
        error={error}
        onConfirm={(note) => void run('release', note)}
        onCancel={close}
      >
        Deletes the pod and its DNS records. The name becomes free for anyone to claim. This can’t be undone.
      </ConfirmDialog>
    </div>
  );
}
