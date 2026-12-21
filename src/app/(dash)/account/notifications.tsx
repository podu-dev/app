'use client';

import { useState } from 'react';
import { SettingRow } from '@/components/ui/setting-row';
import { Switch } from '@/components/ui/switch';
import { sendJson } from '@/lib/client-api';
import s from './account.module.css';

/**
 * Account › Notifications: health alerts (a pod not reaching its site) can be turned off; reminders
 * before a release and decisions on requests and reports always go, so their switches are on and can't be changed. The
 * switch shows the new value at once and goes back if the save fails.
 */
export function NotificationSettings({ initialHealth, email }: { initialHealth: boolean; email: string | null }) {
  const [health, setHealth] = useState(initialHealth);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const change = async (next: boolean) => {
    setBusy(true);
    setError(null);
    setSaved(null);
    setHealth(next);
    const r = await sendJson('/api/account/notifications', 'PATCH', { notifyHealth: next });
    setBusy(false);
    if (!r.ok) {
      setHealth(!next);
      setError(r.error);
      return;
    }
    setSaved(next ? 'Health alerts are on.' : 'Health alerts are off.');
  };

  return (
    <>
      <SettingRow
        level={3}
        title="Health alerts"
        description="An email when a pod stops reaching your site, so you can fix it before it is released."
        extra={
          <p className={s.status} role="status">
            {error ? <span className={s.error}>{error}</span> : saved}
          </p>
        }
      >
        {({ titleId, descriptionId }) => <Switch checked={health} onChange={(v) => void change(v)} labelledBy={titleId} describedBy={descriptionId} busy={busy} />}
      </SettingRow>
      <p className={s.foot}>
        {email ? (
          <>
            Reminders before a pod is released, answers to your requests and any action we take on your pods or account are
            always sent. We send everything to <b className={s.ink}>{email}</b>, the email from the account you first signed in
            with.
          </>
        ) : (
          "The account you first signed in with doesn't share an email address, so we can't email you. Add one there and sign in again."
        )}
      </p>
    </>
  );
}
