'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import btn from '@/components/button.module.css';
import field from '@/components/field.module.css';
import { Icon } from '@/components/ui/icon';
import { lastPointed, onAutoCheck, takeAutoCheck } from './auto-check';
import { HTTPS_PROBLEM_TEXT, HTTPS_SETTLING, HTTPS_SETTLING_MS, HTTPS_STEPS } from './hosts';
import { checkPod, type CheckResult } from './pod-api';
import s from './pod.module.css';

type LineInput = Pick<CheckResult, 'resolves' | 'reaches' | 'https'> & Partial<Pick<CheckResult, 'httpsProblem'>>;
/** `host`: the pod's host id, for its next step. `settling`: the pod was pointed within the last 30 minutes. */
type LineContext = { host?: string | null; settling?: boolean };

/**
 * The result of a check in plain words. `reaches` null: not checked (own nameservers). A .dev address needs HTTPS, so
 * an answer over plain HTTP alone is a problem, never live. When HTTPS fails: why, then the host's next step for that
 * reason if it has one.
 */
export function checkLines(r: LineInput, ctx: LineContext = {}): string[] {
  const lines = [r.resolves ? 'The address resolves in DNS.' : 'The address doesn’t resolve in DNS yet.'];
  if (r.reaches === null) return lines;
  if (r.https) return [...lines, 'Your host answers over HTTPS.'];
  lines.push(r.reaches ? 'Your host answers, but not over HTTPS yet. .dev only works over HTTPS.' : 'Your host didn’t answer.');
  const problem = r.httpsProblem ?? null;
  if (problem) lines.push(HTTPS_PROBLEM_TEXT[problem]);
  const step = problem && ctx.host ? HTTPS_STEPS[ctx.host as keyof typeof HTTPS_STEPS]?.[problem] : undefined;
  if (step) lines.push(step);
  else if (!r.reaches) lines.push('Check the domain settings at your host.');
  else if (!problem) lines.push('Turn on HTTPS at your host.');
  if (ctx.settling && (problem === 'name-mismatch' || problem === 'untrusted')) lines.push(HTTPS_SETTLING);
  return lines;
}

type Shown = { result: CheckResult; host: string | null; checkedAt: number };

/**
 * Check now: asks the server to resolve the pod's address and contact it (POST /api/pods/<name>/check). Nothing is
 * stored; the regular check keeps its own schedule. The result shows next to the button until the page reloads.
 * After Point it saves, it runs once by itself (auto-check.ts), through the same route and limits; a refusal then
 * (the hourly limit, say) shows nothing, since nobody pressed the button.
 */
export function CheckNow({ name, host = null }: { name: string; host?: string | null }) {
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const [error, setError] = useState('');
  const running = useRef(false);
  const run = useCallback(
    async (auto: { host: string } | null) => {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      setError('');
      const r = await checkPod(name);
      running.current = false;
      setBusy(false);
      if (r.ok) setShown({ result: r.result, host: auto?.host ?? host, checkedAt: Date.now() });
      else if (!auto) setError(r.error);
    },
    [name, host],
  );
  useEffect(() => {
    // Takes a waiting request (removing it), so a re-run of this effect never checks twice.
    const take = () => {
      const req = takeAutoCheck(name);
      if (req) void run({ host: req.host });
    };
    take();
    return onAutoCheck(take);
  }, [name, run]);
  const pointed = lastPointed(name);
  const settling = shown !== null && pointed !== null && shown.checkedAt - pointed < HTTPS_SETTLING_MS;
  return (
    <div className={s.row}>
      <button type="button" className={`${btn.secondary} ${btn.sm}`} disabled={busy} onClick={() => void run(null)}>
        <Icon name="refresh" small />
        {busy ? 'Checking…' : 'Check now'}
      </button>
      <div role="status" aria-live="polite" className={s.small}>
        {shown && (
          <>
            <span className={s.ink}>Checked just now.</span>
            <ul className={s.checks}>
              {checkLines(shown.result, { host: shown.host, settling }).map((l) => (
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
