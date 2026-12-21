'use client';

import { useEffect, useRef, useState, type FocusEvent, type FormEvent } from 'react';
import { getV3Token, preloadRecaptcha } from '@/lib/recaptcha-client';
import { DETAILS_MAX, REPORT_REASONS, checkReport, cleanPodInput, normalisePod, prefillPod, type ReasonId, type ReportProblem } from './report-check';
import btn from '@/components/button.module.css';
import { Callout } from '@/components/ui/callout';
import { Icon } from '@/components/ui/icon';
import { pageCss } from '@/components/ui/page';
import s from './report-form.module.css';

type Phase = { kind: 'form' } | { kind: 'sending' } | { kind: 'sent'; pod: string };
type Problem = { field: ReportProblem['field'] | 'form'; message: string };

const FALLBACK_ERROR = 'Something went wrong. Please try again.';
const NETWORK_ERROR = "We couldn't reach Podu. Check your connection and try again.";
const RECAPTCHA_ERROR = "We couldn't load the human check. Reload the page and try again.";
const ERROR_ID = 'r-error';

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/**
 * The report form with the pod prefilled from `?pod=` (the "Report this pod" link on Pod lookup), when it is a valid
 * pod name.
 * It reads the query after mount instead of using useSearchParams: on a static page that hook makes
 * React render the form on the client only (a Suspense bailout), which cost the page about 100 ms of
 * main-thread time on Lighthouse mobile. The static HTML carries the empty form; the prefill remounts it.
 */
export function ReportFormFromUrl() {
  const [pod, setPod] = useState('');
  useEffect(() => {
    setPod(prefillPod(new URLSearchParams(window.location.search).get('pod')));
  }, []);
  return <ReportForm key={pod} initialPod={pod} />;
}

export function ReportForm({ initialPod }: { initialPod: string }) {
  const [pod, setPod] = useState(() => normalisePod(initialPod));
  const [reason, setReason] = useState<ReasonId | null>(null);
  const [details, setDetails] = useState('');
  const [email, setEmail] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });
  const [problem, setProblem] = useState<Problem | null>(null);
  // Where focus goes after the next render: the field with the problem, the message, the sent panel or the pod field.
  const [focusTarget, setFocusTarget] = useState<string | null>(null);

  const formRef = useRef<HTMLFormElement>(null);
  const sentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusTarget) return;
    const el = focusTarget === 'sent' ? sentRef.current : formRef.current?.querySelector<HTMLElement>(focusTarget);
    el?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  const sending = phase.kind === 'sending';
  const invalid = (field: ReportProblem['field']) => (problem?.field === field ? true : undefined);
  const describe = (field: ReportProblem['field'], extra?: string) =>
    [extra, problem?.field === field ? ERROR_ID : null].filter(Boolean).join(' ') || undefined;

  /** Editing the field a problem points at clears the message and that field's invalid state. */
  function clearProblemFor(field: ReportProblem['field']) {
    if (problem?.field === field) setProblem(null);
  }

  function showProblem(p: Problem) {
    setProblem(p);
    setPhase({ kind: 'form' });
    const selector = { pod: '#r-pod', reason: 'input[name="reason"]', details: '#r-details', email: '#r-email', form: `#${ERROR_ID}` }[p.field];
    setFocusTarget(selector);
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending) return;
    const name = normalisePod(pod);
    setPod(name);
    const found = checkReport({ pod: name, reason, details, email });
    if (found || !reason) {
      showProblem(found ?? { field: 'reason', message: 'Choose a reason from the list.' });
      return;
    }
    setProblem(null);
    setPhase({ kind: 'sending' });

    let recaptchaToken: string;
    try {
      recaptchaToken = await getV3Token('report');
    } catch {
      showProblem({ field: 'form', message: RECAPTCHA_ERROR });
      return;
    }

    const mail = email.trim();
    const payload = { podName: name, reason, details: details.trim(), ...(mail ? { reporterEmail: mail } : {}), recaptchaToken };
    let res: Response;
    let body: Record<string, unknown>;
    try {
      res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });
      const raw: unknown = await res.json().catch(() => null);
      body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    } catch {
      showProblem({ field: 'form', message: NETWORK_ERROR });
      return;
    }
    if (res.status === 201 && body.ok === true) {
      setPhase({ kind: 'sent', pod: name });
      setFocusTarget('sent');
      return;
    }
    // 400 and 429 (and a v2 challenge, which reports don't use today) carry the API's own message, shown as-is.
    showProblem({ field: 'form', message: str(body.error) ?? FALLBACK_ERROR });
  }

  function onFocus(e: FocusEvent<HTMLFormElement>) {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) preloadRecaptcha();
  }

  function reportAnother() {
    setPod('');
    setReason(null);
    setDetails('');
    setEmail('');
    setProblem(null);
    setPhase({ kind: 'form' });
    setFocusTarget('#r-pod');
  }

  if (phase.kind === 'sent') {
    return (
      <div className={pageCss.panel}>
        <div ref={sentRef} role="status" tabIndex={-1} className={`${pageCss.panelBody} ${s.sent}`}>
          <Callout tone="ok" title={<>Report received for <span className={s.monoName}>{phase.pod}.podu.dev</span>.</>}>
            We aim to act on clear phishing within 24 hours. If you left an email, we&apos;ll tell you what we did.
          </Callout>
          <div className={pageCss.actions}>
            <button type="button" className={`${btn.secondary} ${btn.sm}`} onClick={reportAnother}>
              Report another pod
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form ref={formRef} className={pageCss.panel} onSubmit={onSubmit} onFocus={onFocus} noValidate aria-label="Report a pod">
      <div className={pageCss.panelBody}>
        <div className={s.field}>
          <label htmlFor="r-pod" className={s.label}>
            Pod address
          </label>
          <div className={s.podField}>
            <input
              id="r-pod"
              name="pod"
              className={s.podInput}
              value={pod}
              onChange={(e) => {
                setPod(cleanPodInput(e.target.value));
                clearProblemFor('pod');
              }}
              onBlur={() => setPod(normalisePod)}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              inputMode="url"
              maxLength={80}
              placeholder="name"
              aria-invalid={invalid('pod')}
              aria-describedby={describe('pod')}
            />
            <span className={s.suffix} aria-hidden="true">
              .podu.dev
            </span>
          </div>
        </div>

        <fieldset className={s.reasons} aria-describedby={describe('reason')}>
          <legend className={s.legend}>What&apos;s wrong?</legend>
          <div className={s.choices} data-invalid={invalid('reason')}>
            {REPORT_REASONS.map((r) => (
              <label key={r.id} className={s.choice}>
                <input
                  type="radio"
                  name="reason"
                  value={r.id}
                  checked={reason === r.id}
                  onChange={() => {
                    setReason(r.id);
                    clearProblemFor('reason');
                  }}
                />
                {r.label}
              </label>
            ))}
          </div>
        </fieldset>

        <div className={s.field}>
          <label htmlFor="r-details" className={s.label}>
            Details
          </label>
          <textarea
            id="r-details"
            name="details"
            rows={4}
            className={s.textarea}
            value={details}
            onChange={(e) => {
              setDetails(e.target.value);
              clearProblemFor('details');
            }}
            maxLength={DETAILS_MAX}
            aria-invalid={invalid('details')}
            aria-describedby={describe('details', 'r-details-hint')}
          />
          <span id="r-details-hint" className={s.hint}>
            Links and what you saw. Don&apos;t send passwords or personal data.
          </span>
        </div>

        <div className={s.field}>
          <label htmlFor="r-email" className={s.label}>
            Your email <span className={s.labelNote}>(optional)</span>
          </label>
          <input
            id="r-email"
            name="email"
            type="email"
            autoComplete="email"
            className={s.input}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              clearProblemFor('email');
            }}
            maxLength={254}
            aria-invalid={invalid('email')}
            aria-describedby={describe('email', 'r-email-hint')}
          />
          <span id="r-email-hint" className={s.hint}>
            Only to tell you what we did.
          </span>
        </div>

        {problem && (
          <p id={ERROR_ID} role="alert" tabIndex={-1} className={s.error}>
            <Icon name="alert" small />
            <span>{problem.message}</span>
          </p>
        )}
      </div>

      <div className={`${pageCss.panelFoot} ${s.foot}`}>
        <button type="submit" className={btn.primary} disabled={sending} aria-busy={sending || undefined}>
          {sending ? 'Sending…' : 'Send report'}
        </button>
        <p className={s.notice}>
          Protected by reCAPTCHA. Google&apos;s <a href="https://policies.google.com/privacy">Privacy Policy</a> and{' '}
          <a href="https://policies.google.com/terms">Terms</a> apply.
        </p>
      </div>
    </form>
  );
}
