'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Switch } from '@/components/ui/switch';
import { sendJson } from '@/lib/client-api';
import s from './announcements.module.css';

const url = (id: number) => `/api/admin/announcements/${id}`;

/**
 * One row's on/off switch and Delete. The switch moves at once and goes back, with the error under it, if saving
 * fails; Delete asks first. Both refresh the list after a change, so the status chip follows.
 */
export function AnnouncementRowActions({ id, title, enabled }: { id: number; title: string; enabled: boolean }) {
  const uid = useId();
  const router = useRouter();
  const [on, setOn] = useState(enabled);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const toggle = async (next: boolean) => {
    setOn(next);
    setSwitching(true);
    setSwitchError(null);
    const r = await sendJson(`${url(id)}/toggle`, 'POST', { enabled: next });
    setSwitching(false);
    if (!r.ok) {
      setOn(!next);
      setSwitchError(r.error);
      return;
    }
    router.refresh();
  };

  const remove = async () => {
    setDeleting(true);
    setDeleteError(null);
    const r = await sendJson(url(id), 'DELETE', {});
    setDeleting(false);
    if (!r.ok) return setDeleteError(r.error);
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <div className={s.rowActions}>
        <span id={`${uid}-name`} className="sr-only">
          Show {title}
        </span>
        <Switch checked={on} onChange={(x) => void toggle(x)} labelledBy={`${uid}-name`} describedBy={switchError ? `${uid}-err` : undefined} busy={switching} />
        <button type="button" className={`${btn.ghost} ${btn.sm}`} onClick={() => setOpen(true)}>
          Delete<span className="sr-only"> {title}</span>
        </button>
      </div>
      {switchError && (
        <p id={`${uid}-err`} className={s.rowError} role="alert">
          {switchError}
        </p>
      )}
      <ConfirmDialog
        open={open}
        title="Delete this announcement?"
        confirmLabel="Delete announcement"
        destructive
        busy={deleting}
        error={deleteError}
        onConfirm={() => void remove()}
        onCancel={() => {
          setOpen(false);
          setDeleteError(null);
        }}
      >
        It disappears from every page at once. The audit log keeps what it said.
      </ConfirmDialog>
    </>
  );
}
