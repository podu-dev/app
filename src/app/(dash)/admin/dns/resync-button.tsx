'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { call } from '@/app/(dash)/pods/[name]/_components/pod-api';
import s from '../ops.module.css';

/**
 * Re-sync one pod (the existing admin API: re-applies its records, audit-logged). It changes nothing for the owner
 * beyond retrying their own records, so it needs no reason. The page refreshes to show the new state.
 */
export function ResyncButton({ name }: { name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async () => {
    setBusy(true);
    setMsg(null);
    const r = await call(`/api/admin/pods/${encodeURIComponent(name)}/resync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: 'Re-synced. See the state for the result.' } : { ok: false, text: r.error });
    if (r.ok) router.refresh();
  };

  return (
    <div className={s.actionsRow}>
      <button type="button" className={`${btn.secondary} ${btn.sm}`} onClick={() => void run()} disabled={busy} aria-busy={busy || undefined} aria-label={`Re-sync ${name}.podu.dev`}>
        {busy ? 'Re-syncing…' : 'Re-sync'}
      </button>
      <span className={s.ok} role="status">
        {msg?.ok ? msg.text : ''}
      </span>
      {msg && !msg.ok && (
        <span className={s.err} role="alert">
          {msg.text}
        </span>
      )}
    </div>
  );
}
