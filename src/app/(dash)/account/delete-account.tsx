'use client';

import { useState } from 'react';
import btn from '@/components/button.module.css';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SettingRow } from '@/components/ui/setting-row';
import { sendJson } from '@/lib/client-api';
import { KEEP_DAYS } from '@/lib/retention';

const PRIVACY = 'privacy@podu.dev';
/** Where the browser goes once the account is gone and the session cookie cleared: the public home. */
export const AFTER_DELETE = '/';

const mailto = <a href={`mailto:${PRIVACY}`}>{PRIVACY}</a>;

/**
 * Account › Delete my account. Open only with no pods left, in any
 * status; a banned account writes to privacy@ (deleting could get around the ban). The dialog unlocks when the GitHub
 * username is typed; POST /api/account/delete checks everything again. `go` is injectable for tests.
 */
export function DeleteAccount({ login, pods, banned, go }: { login: string; pods: number; banned: boolean; go?: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = banned ? 'banned' : pods > 0 ? 'pods' : null;

  const description =
    blocked === 'banned' ? (
      <>This account is banned, so it can&apos;t be deleted here. To have your data deleted, write to {mailto}.</>
    ) : blocked === 'pods' ? (
      <>
        Release your {pods === 1 ? 'pod' : `${pods} pods`} first. A pod that was taken down can&apos;t be released; write to {mailto}.
      </>
    ) : (
      <>Removes your Podu account and any open requests. You&apos;ll type your username to confirm.</>
    );

  const confirm = async () => {
    setBusy(true);
    setError(null);
    const r = await sendJson('/api/account/delete', 'POST', { confirm: login });
    if (!r.ok) {
      setBusy(false);
      setError(r.error);
      return;
    }
    (go ?? ((url: string) => window.location.assign(url)))(AFTER_DELETE);
  };

  return (
    <SettingRow level={2} title="Delete my account" description={description}>
      {blocked === 'banned'
        ? undefined
        : ({ descriptionId }) => (
            <>
              <button type="button" className={btn.danger} disabled={blocked !== null} aria-describedby={descriptionId} onClick={() => setOpen(true)}>
                Delete account…
              </button>
              <ConfirmDialog
                open={open}
                title="Delete your account?"
                confirmLabel="Delete account"
                destructive
                typedConfirm={login}
                busy={busy}
                error={error}
                onConfirm={() => void confirm()}
                onCancel={() => {
                  setOpen(false);
                  setError(null);
                }}
              >
                This deletes your Podu account and any open requests at once. You can&apos;t undo this. Your audit history ages out within {KEEP_DAYS} days. You
                can sign in again later, which starts a new account.
              </ConfirmDialog>
            </>
          )}
    </SettingRow>
  );
}
