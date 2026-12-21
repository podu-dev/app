'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { call } from '@/app/(dash)/pods/[name]/_components/pod-api';
import s from '../ops.module.css';

/** The services' rule (requiredNote / optionalNote in src/lib/admin/common.ts). */
const NOTE_MIN = 3;
const NOTE_MAX = 500;

type Props = {
  /** The approve and reject API paths (src/lib/admin/queue.ts decisionUrl). */
  approveUrl: string;
  rejectUrl: string;
  /** "Approve", or "Approve for this user" for a name. */
  approveLabel: string;
  /** Names the request for the field and the buttons' group: "email (MX) request for alice.podu.dev". */
  subject: string;
  /** Who reads the note: "owner" or "requester". */
  reader: 'owner' | 'requester';
  /** Preset texts that fill the note (e.g. a brand or trademark refusal); still editable. */
  presets?: readonly { label: string; value: string }[];
};

/**
 * The decision under a queued request: one note field, optional when approving and
 * required when rejecting (3 to 500 characters, as the API checks), then Approve and Reject. The API re-checks,
 * audits and mails; the page refreshes after.
 */
export function QueueDecision({ approveUrl, rejectUrl, approveLabel, subject, reader, presets = [] }: Props) {
  const id = useId();
  const router = useRouter();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const fid = `${id}-note`;
  const errId = `${id}-err`;

  const decide = async (decision: 'approve' | 'reject') => {
    const text = note.trim();
    if (decision === 'reject' && text.length < NOTE_MIN) {
      setError(`Write a note of at least ${NOTE_MIN} characters to reject. The ${reader} gets it by email.`);
      document.getElementById(fid)?.focus();
      return;
    }
    if (text.length > 0 && text.length < NOTE_MIN) {
      setError(`A note needs at least ${NOTE_MIN} characters, or leave it empty.`);
      document.getElementById(fid)?.focus();
      return;
    }
    setBusy(decision);
    setError(null);
    const r = await call(decision === 'approve' ? approveUrl : rejectUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(text ? { note: text } : {}),
    });
    setBusy(null);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setDone(decision === 'approve' ? 'Approved.' : 'Rejected.');
    router.refresh();
  };

  return (
    <>
      <div className={`${s.panelBody} ${s.noTop}`}>
        <div className={s.field}>
        <label htmlFor={fid} className={s.label}>
          Note to the {reader}
        </label>
        <textarea
          id={fid}
          className={s.input}
          rows={2}
          value={note}
          maxLength={NOTE_MAX}
          onChange={(e) => setNote(e.target.value)}
          aria-describedby={`${id}-hint${error ? ` ${errId}` : ''}`}
          aria-invalid={error ? true : undefined}
          disabled={busy !== null}
        />
        <p id={`${id}-hint`} className={s.hint}>
          Optional when approving, required when rejecting. It goes to the {reader} by email.
        </p>
        {presets.length > 0 && (
          <div className={s.presets} role="group" aria-label="Preset notes">
            {presets.map((p) => (
              <button key={p.label} type="button" className={`${btn.secondary} ${btn.sm}`} aria-controls={fid} onClick={() => setNote(p.value)} disabled={busy !== null}>
                {p.label}
              </button>
            ))}
          </div>
        )}
        {error && (
          <p id={errId} className={s.err} role="alert">
            {error}
          </p>
        )}
        </div>
      </div>
      <div className={`${s.panelFoot} ${s.decisionFoot}`} role="group" aria-label={`Decision on the ${subject}`}>
        <button type="button" className={`${btn.danger} ${btn.sm}`} onClick={() => void decide('reject')} disabled={busy !== null} aria-busy={busy === 'reject' || undefined}>
          {busy === 'reject' ? 'Rejecting…' : 'Reject'}
        </button>
        <button type="button" className={`${btn.primary} ${btn.sm}`} onClick={() => void decide('approve')} disabled={busy !== null} aria-busy={busy === 'approve' || undefined}>
          {busy === 'approve' ? 'Approving…' : approveLabel}
        </button>
        <span className={s.ok} role="status">
          {done ?? ''}
        </span>
      </div>
    </>
  );
}
