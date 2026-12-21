'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { call } from '@/app/(dash)/pods/[name]/_components/pod-api';
import s from '../ops.module.css';

/**
 * Send test email and Disconnect: the test posts once and refreshes the page
 * either way (a failed send changes the status shown); Disconnect asks first, then drops the stored sign-in.
 */
export function MailActions({ canTest, canDisconnect, testTo }: { canTest: boolean; canDisconnect: boolean; testTo: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState<'test' | 'disconnect' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const post = (path: string) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

  const test = async () => {
    setBusy('test');
    setMsg(null);
    const r = await post('/api/admin/mail/test');
    setBusy(null);
    setMsg(r.ok ? { ok: true, text: testTo ? `Test email sent to ${testTo}.` : 'Test email sent.' } : { ok: false, text: r.error });
    router.refresh();
  };
  const disconnect = async () => {
    setBusy('disconnect');
    setDialogError(null);
    const r = await post('/api/admin/mail/disconnect');
    setBusy(null);
    if (!r.ok) return setDialogError(r.error);
    setConfirm(false);
    setMsg({ ok: true, text: 'Disconnected. No mail goes out until Outlook is connected again.' });
    router.refresh();
  };

  return (
    <>
      {canTest && (
        <button type="button" className={`${btn.primary} ${btn.sm}`} onClick={() => void test()} disabled={busy !== null} aria-busy={busy === 'test' || undefined}>
          {busy === 'test' ? 'Sending…' : testTo ? `Send test email to ${testTo}` : 'Send test email'}
        </button>
      )}
      {canDisconnect && (
        <button type="button" className={`${btn.danger} ${btn.sm}`} onClick={() => setConfirm(true)} disabled={busy !== null}>
          Disconnect
        </button>
      )}
      <span className={s.ok} role="status">
        {msg?.ok ? msg.text : ''}
      </span>
      {msg && !msg.ok && (
        <span className={s.err} role="alert">
          {msg.text}
        </span>
      )}
      <ConfirmDialog
        open={confirm}
        title="Disconnect Outlook?"
        confirmLabel="Disconnect"
        destructive
        busy={busy === 'disconnect'}
        error={dialogError}
        onConfirm={() => void disconnect()}
        onCancel={() => {
          setConfirm(false);
          setDialogError(null);
        }}
      >
        Drops the stored sign-in. Podu sends no mail until the mailbox is connected again.
      </ConfirmDialog>
    </>
  );
}
