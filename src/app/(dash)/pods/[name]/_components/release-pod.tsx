'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { deletePod } from './pod-api';
import s from './pod.module.css';

export const RELEASING = "Releasing… We're removing its DNS records. This finishes within a few minutes.";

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
