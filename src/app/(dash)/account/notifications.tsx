'use client';

import { useState } from 'react';
import { SettingRow } from '@/components/ui/setting-row';
import { Switch } from '@/components/ui/switch';
import { sendJson } from '@/lib/client-api';
import s from './account.module.css';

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
      <SettingRow level={3} title="Reminders before a release" description="Always on. We tell you before a pod you haven't pointed, or one that stopped working, is released.">
        {({ titleId, descriptionId }) => <Switch checked labelledBy={titleId} describedBy={descriptionId} disabled />}
      </SettingRow>
      <SettingRow level={3} title="Decisions and takedowns" description="Always on. Answers to your requests, and any action we take on your pods or account.">
        {({ titleId, descriptionId }) => <Switch checked labelledBy={titleId} describedBy={descriptionId} disabled />}
      </SettingRow>
      <p className={s.foot}>
        {email ? (
          <>
            We send them to <b className={s.ink}>{email}</b>, the email from the account you first signed in with.
          </>
        ) : (
          "The account you first signed in with doesn't share an email address, so we can't email you. Add one there and sign in again."
        )}
      </p>
    </>
  );
}
