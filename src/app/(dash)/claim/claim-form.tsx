'use client';

import { useEffect, useRef, useState, type FocusEvent, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import type { ClaimAvailability } from '@/lib/pods/claim-availability';
import { takenMessage } from '@/lib/pods/taken';
import { getV3Token, preloadRecaptcha, renderV2 } from '@/lib/recaptcha-client';
import { normaliseName, type Result } from './name-result';
import { DoneFallback, RequestedFallback } from './result-fallback';
import { useNameCheck } from './use-name-check';
import btn from '@/components/button.module.css';
import { Badge } from '@/components/ui/badge';
import { Icon } from '@/components/ui/icon';
import { Page, PageHead, Split, pageCss } from '@/components/ui/page';
import s from './claim.module.css';

type Phase = { kind: 'form' } | { kind: 'done'; name: string; reservedUntil: string | null } | { kind: 'requested'; name: string };
/** A free name is claimed; a request-only name (check says `request`) is asked for instead. */
type Action = 'claim' | 'name_request';
type Human = { recaptchaToken: string } | { recaptchaV2Token: string; challengeToken?: string };

export type ClaimFormProps = {
  initialName: string;
  /** Whether this user can claim now, with the reason when not (server-side, same rules as the API). */
  availability: ClaimAvailability;
  /** Why a name request (a request-only name) can't be sent now, e.g. during early access; null when it can. */
  nameRequestClosed: string | null;
  /** The early-access note shown under the form while PRELAUNCH=1 (null after launch or with a personal limit). */
  earlyAccessNote: string | null;
  podsLeft: number;
  limit: number;
  /** The public site's origin, for the Terms and the Acceptable Use Policy. */
  siteUrl: string;
  /** The side column (ClaimAside), rendered on the server: static text that never hydrates as part of this form. */
  aside: React.ReactNode;
};

const FALLBACK_ERROR = 'Something went wrong. Please try again.';
const NETWORK_ERROR = "We couldn't reach Podu. Check your connection and try again.";
const RECAPTCHA_ERROR = "We couldn't load the human check. Reload the page and try again.";
// 'request' is not a problem here: it switches the form to "Ask for this name".
const PROBLEM_KINDS = new Set(['taken', 'reserved', 'invalid']);
const REASON_MIN = 10;
const REASON_MAX = 500;
const ENDPOINT: Record<Action, string> = { claim: '/api/pods', name_request: '/api/name-requests' };

// The result panels are only shown after a successful send: their code loads then (prefetched when the send starts),
// not with the page, so /claim hydrates less on a phone (Lighthouse 2026-11-23). If that code fails to load (a network
// drop, a new deploy), a small stand-in from this chunk shows the outcome instead of Next's "Application error".
const loadDone = () =>
  import('./done-panel').then(
    (m) => m.DonePanel,
    () => DoneFallback,
  );
const loadRequested = () =>
  import('./requested-panel').then(
    (m) => m.RequestedPanel,
    () => RequestedFallback,
  );
const DonePanel = dynamic(loadDone);
const RequestedPanel = dynamic(loadRequested);

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const plural = (n: number) => (n === 1 ? 'pod' : 'pods');

/** What to say under the name for a check result; a taken name gets two suggestions. */
function nameMessage(check: Result, name: string): string | null {
  switch (check.kind) {
    case 'idle':
    case 'free':
    case 'request':
      return null;
    case 'taken':
      return takenMessage(name);
    default:
      return check.message;
  }
}

/**
 * Claim a pod: the name only, checked live; reserved for the user at once. The Claim button
 * sits in the name box; when it can't be used, the reason under the box says why (aria-describedby).
 */
export function ClaimForm({ initialName, availability, nameRequestClosed, earlyAccessNote, podsLeft, limit, siteUrl, aside }: ClaimFormProps) {
  const router = useRouter();
  const [name, setName] = useState(() => normaliseName(initialName).slice(0, 63));
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });
  const [error, setError] = useState<string | null>(null);
  // The action the API asked the v2 checkbox for. A challenge only counts for that action.
  const [challengeFor, setChallengeFor] = useState<Action | null>(null);
  // The signed token the API sent with the v2 challenge; it goes back with the v2 token.
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  // A solved v2 token that has not been sent yet (the form stopped being valid before it was solved).
  const [v2Token, setV2Token] = useState<string | null>(null);
  // Bumped on every v2 challenge, so a second challenge (an expired token) renders a fresh checkbox.
  const [challengeRound, setChallengeRound] = useState(0);
  const v2Box = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

  const check = useNameCheck(name);
  const action: Action = check.kind === 'request' ? 'name_request' : 'claim';
  const asking = action === 'name_request';
  const challenge = challengeFor === action;
  const podName = name || 'yourname';

  const nameError = !name ? (nameTouched ? 'Enter a name.' : null) : nameMessage(check, name);
  const nameBlocked = !name || PROBLEM_KINDS.has(check.kind);
  const reasonLength = reason.trim().length;
  const reasonOk = reasonLength >= REASON_MIN && reasonLength <= REASON_MAX;
  // Why the form itself can't be sent, ignoring the human check. Closed (pod limit; name requests during early access)
  // comes first.
  const closedReason = availability.kind !== 'open' ? availability.reason : asking ? nameRequestClosed : null;
  const formBlock =
    closedReason
      ? closedReason
      : nameBlocked
        ? 'Fix the pod name first.'
        : asking && !reasonOk
          ? `Tell us why you need it in ${REASON_MIN} to ${REASON_MAX} characters.`
          : null;
  const blockReason = formBlock ?? (challenge && !v2Token ? "Tick the box above to confirm you're human." : null);

  // Always the latest form state, for the v2 callback that resolves after the user ticks the box.
  // It only sends straight away if the form is still valid; otherwise the token waits for the next press.
  const onV2Solved = useRef<(token: string) => void>(() => {});
  useEffect(() => {
    onV2Solved.current = (token) => {
      if (formBlock) setV2Token(token);
      else void post(v2Human(token));
    };
  });

  // The API asked for the v2 checkbox: render it in the form; solving it resubmits with its token.
  useEffect(() => {
    const box = v2Box.current;
    if (!challenge || phase.kind !== 'form' || !box) return;
    let active = true;
    // A fresh child each time, so a re-render never asks Google to render twice into one element.
    const slot = document.createElement('div');
    box.appendChild(slot);
    renderV2(slot)
      .then((token) => {
        if (active) onV2Solved.current(token);
      })
      .catch(() => {
        if (active) setError(RECAPTCHA_ERROR);
      });
    return () => {
      active = false;
      slot.remove();
    };
  }, [challenge, challengeRound, phase.kind, action]);

  // Back on the form with a message: move focus to it so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (phase.kind === 'form' && error) errorRef.current?.focus();
  }, [phase.kind, error]);

  function v2Human(token: string): Human {
    return challengeToken ? { recaptchaV2Token: token, challengeToken } : { recaptchaV2Token: token };
  }

  function backToForm(message: string, needsV2 = false, nextChallengeToken: string | null = null) {
    setSending(false);
    setChallengeFor(needsV2 ? action : null);
    setChallengeToken(needsV2 ? nextChallengeToken : null);
    if (needsV2) setChallengeRound((n) => n + 1);
    setV2Token(null);
    setError(message);
    setPhase({ kind: 'form' });
  }

  function succeeded(next: Phase) {
    setSending(false);
    setChallengeFor(null);
    setChallengeToken(null);
    setError(null);
    setPhase(next);
    // The top bar's counts (pods, open requests) come from the server: fetch them again.
    router.refresh();
  }

  async function post(human: Human) {
    setV2Token(null);
    setSending(true);
    // Fetch the result panel's code while the request runs (a failed prefetch only means it loads on show).
    (asking ? loadRequested : loadDone)().catch(() => {});
    // Claiming asks for the name only: the pod is reserved, then pointed from its page.
    const payload = { name, ...(asking ? { reason: reason.trim() } : {}), ...human };
    let res: Response;
    let body: Record<string, unknown>;
    try {
      res = await fetch(ENDPOINT[action], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      const raw: unknown = await res.json().catch(() => null);
      body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    } catch {
      backToForm(NETWORK_ERROR);
      return;
    }
    if (asking && res.status === 201 && body.ok === true) return succeeded({ kind: 'requested', name });
    if (!asking && res.status === 201 && body.status === 'reserved') {
      const pod = (body.pod && typeof body.pod === 'object' ? body.pod : {}) as { reservedUntil?: unknown };
      return succeeded({ kind: 'done', name, reservedUntil: str(pod.reservedUntil) });
    }
    const needsV2 = res.status === 400 && body.challenge === 'v2';
    backToForm(str(body.error) ?? FALLBACK_ERROR, needsV2, needsV2 ? str(body.challengeToken) : null);
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (blockReason || sending) return;
    setError(null);
    if (challenge && v2Token) {
      await post(v2Human(v2Token));
      return;
    }
    setSending(true);
    let token: string;
    try {
      token = await getV3Token(action);
    } catch {
      backToForm(RECAPTCHA_ERROR);
      return;
    }
    await post({ recaptchaToken: token });
  }

  function onFocus(e: FocusEvent<HTMLFormElement>) {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) preloadRecaptcha();
  }

  function again() {
    setName('');
    setNameTouched(false);
    setReason('');
    setPhase({ kind: 'form' });
  }

  if (phase.kind === 'done') return <DonePanel name={phase.name} reservedUntil={phase.reservedUntil} />;
  if (phase.kind === 'requested') return <RequestedPanel name={phase.name} onAgain={again} />;

  const left = Math.max(0, podsLeft);
  const checkProblem = nameError && check.kind !== 'error';

  return (
    <Page>
      <PageHead
        title={asking ? 'Ask for this name' : 'Claim a pod'}
        sub={
          asking
            ? "This name is available on request. Tell us what it's for. A person reads every request, and we email you the decision."
            : "Pick a name. It's yours straight away, with no review. Point it at your host whenever you're ready."
        }
        actions={<span className={s.left}>{`${left} of ${limit} ${plural(limit)} left`}</span>}
      />
      <Split
        asideLabel="How claiming works"
        aside={aside}
      >
        <form className={pageCss.panel} onSubmit={onSubmit} onFocus={onFocus} noValidate aria-label={asking ? 'Ask for this name' : 'Claim a pod'}>
          <div className={pageCss.panelBody}>
            <label htmlFor="c-name" className={s.fieldLabel}>
              Pod name
            </label>
            <div className={s.claimbox}>
              {/* A press on the box beside the name (or on the suffix) puts the caret in the name. */}
            <div
              className={s.box}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget || !(e.target instanceof HTMLInputElement)) {
                  e.preventDefault();
                  document.getElementById('c-name')?.focus();
                }
              }}
            >
                <input
                  id="c-name"
                  name="name"
                  className={s.boxInput}
                  // The width without field-sizing (claim.module.css): the name's length, or the placeholder's.
                  style={{ '--chars': (name || 'yourname').length } as React.CSSProperties}
                  value={name}
                  onChange={(e) => {
                    setName(normaliseName(e.target.value).slice(0, 63));
                    setNameTouched(true);
                  }}
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  inputMode="url"
                  maxLength={63}
                  placeholder="yourname"
                  aria-invalid={nameError && nameBlocked ? true : undefined}
                  aria-describedby="c-name-status"
                />
                <span className={s.suffix} aria-hidden="true">
                  .podu.dev
                </span>
              </div>
              <button
                type="submit"
                className={`${btn.primary} ${s.submit}`}
                disabled={!!blockReason || sending}
                aria-busy={sending || undefined}
                aria-describedby={blockReason ? 'c-block' : undefined}
              >
                {asking ? (
                  sending ? (
                    'Sending…'
                  ) : (
                    'Send request'
                  )
                ) : sending ? (
                  'Claiming…'
                ) : (
                  <>
                    Claim<span className="sr-only"> {podName}.podu.dev</span>
                  </>
                )}
              </button>
            </div>
            <div id="c-name-status" className={s.status} aria-live="polite">
              {check.kind === 'free' && (
                <p className={s.free}>
                  <span className={s.dot} aria-hidden="true" />
                  <span className={s.wrapAnywhere}>{name}.podu.dev is free</span>
                </p>
              )}
              {asking && (
                <p className={s.onRequest}>
                  <span className={s.requestDot} aria-hidden="true" />
                  <strong>Available on request.</strong>
                </p>
              )}
              {nameError && (
                <p className={checkProblem ? s.error : s.mutedSmall}>
                  {checkProblem && <Icon name="alert" small />}
                  <span>{nameError}</span>
                </p>
              )}
            </div>

            {asking && (
              <div className={s.field}>
                <label htmlFor="c-reason" className={s.fieldLabel}>
                  Why do you need this name?
                </label>
                <textarea
                  id="c-reason"
                  name="reason"
                  className={s.textarea}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={REASON_MAX}
                  rows={4}
                  placeholder="What you'll host on it, and why this name"
                  aria-describedby="c-reason-hint"
                />
                <p id="c-reason-hint" className={s.mutedSmall}>
                  {REASON_MIN} to {REASON_MAX} characters. A person reads it before deciding.
                </p>
              </div>
            )}

            {challenge && <div ref={v2Box} className={s.v2} data-testid="recaptcha-v2" />}
            {error && (
              <p ref={errorRef} tabIndex={-1} role="alert" className={s.formError}>
                <Icon name="alert" small />
                <span>{error}</span>
              </p>
            )}

            {blockReason && (
              <p id="c-block" className={s.blockReason}>
                <Icon name={availability.kind === 'open' && asking && nameRequestClosed ? 'lock' : 'info'} small />
                <span>{blockReason}</span>
              </p>
            )}
            <p className={s.mutedSmall}>
              By {asking ? 'sending the request' : 'claiming'}, you agree to the <a href={`${siteUrl}/terms`}>Terms</a> and the{' '}
              <a href={`${siteUrl}/acceptable-use`}>Acceptable Use Policy</a>.
            </p>
            <p className={s.notice}>
              Protected by reCAPTCHA. Google&apos;s <a href="https://policies.google.com/privacy">Privacy Policy</a> and{' '}
              <a href="https://policies.google.com/terms">Terms</a> apply.
            </p>
          </div>
          {earlyAccessNote && (
            <div className={pageCss.panelFootQuiet}>
              <Badge tone="outline">Early access</Badge>
              <span className={s.adminText}>{earlyAccessNote}</span>
            </div>
          )}
        </form>
      </Split>
    </Page>
  );
}
