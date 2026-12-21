'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { deletePod } from './pod-api';
import s from './pod.module.css';

export const RELEASING = "Releasing… We're removing its DNS records. This finishes within a few minutes.";

/**
 * Danger zone: release the pod. The confirm dialog asks for the pod's name; its
 * button unlocks only when the name matches. A 200 means it is gone: back to My Pods, refreshed. A 202 means DNS removal
 * was left to the sync cron: the page refreshes into its read-only "Releasing…" state.
 */
export function ReleasePod({ name }: { name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const opener = useRef<HTMLButtonElement>(null);

  const cancel = () => {
    setOpen(false);
    setError('');
    // Back to the button (some browsers don't focus a button on click, so the dialog can't always find it).
    requestAnimationFrame(() => opener.current?.focus());
  };
  const release = async () => {
    setBusy(true);
    setError('');
    const r = await deletePod(name);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setOpen(false);
    if (r.status === 202) {
      setNotice(RELEASING);
      router.refresh();
      return;
    }
    // Leave first, then refresh: the router runs them in order, so the sidebar's counts update too.
    router.replace('/pods');
    router.refresh();
  };

  return (
    <section id="danger" aria-labelledby="danger-title" className={s.danger}>
      <div className={s.dangerText}>
        <h2 id="danger-title" className={s.dangerTitle}>
          Danger zone
        </h2>
        <p className={s.small}>Releasing removes its records and frees {name}.podu.dev for anyone to claim. This can&apos;t be undone.</p>
        <p role="status" aria-live="polite" className={s.statusLine}>
          {notice}
        </p>
      </div>
      {!notice && (
        <button ref={opener} type="button" className={`${btn.danger} ${s.wrapBtn}`} onClick={() => setOpen(true)}>
          Release {name}
        </button>
      )}
      <ConfirmDialog
        open={open}
        title={`Release ${name}?`}
        confirmLabel={`Release ${name}`}
        destructive
        typedConfirm={name}
        busy={busy}
        error={error}
        onConfirm={() => void release()}
        onCancel={cancel}
      >
        This removes its records and frees <span className={s.mono}>{name}.podu.dev</span> for anyone to claim. You can&apos;t undo this.
      </ConfirmDialog>
    </section>
  );
}
