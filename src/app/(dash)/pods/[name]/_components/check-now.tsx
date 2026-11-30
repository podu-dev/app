'use client';

import { useState } from 'react';
import btn from '@/components/button.module.css';
import field from '@/components/field.module.css';
import { Icon } from '@/components/ui/icon';
import { checkPod, type CheckResult } from './pod-api';
import s from './pod.module.css';

export function checkLines(r: Pick<CheckResult, 'resolves' | 'reaches' | 'https'>): string[] {
  const lines = [r.resolves ? 'The address resolves in DNS.' : "The address doesn't resolve in DNS yet."];
  if (r.reaches === null) return lines;
  if (!r.reaches) return [...lines, "Your host didn't answer. Check the domain settings at your host."];
  return [...lines, r.https ? 'Your host answers over HTTPS.' : 'Your host answers, but not over HTTPS yet. Turn on HTTPS at your host.'];
}

export function CheckNow({ name }: { name: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    const r = await checkPod(name);
    setBusy(false);
    if (r.ok) setResult(r.result);
    else setError(r.error);
  };
  return (
    <div className={s.row}>
      <button type="button" className={`${btn.secondary} ${btn.sm}`} disabled={busy} onClick={() => void run()}>
        <Icon name="refresh" small />
        {busy ? 'Checking…' : 'Check now'}
      </button>
      <div role="status" aria-live="polite" className={s.small}>
        {result && (
          <>
            <span className={s.ink}>Checked just now.</span>
            <ul className={s.checks}>
              {checkLines(result).map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className={field.error}>
          {error}
        </p>
      )}
    </div>
  );
}
