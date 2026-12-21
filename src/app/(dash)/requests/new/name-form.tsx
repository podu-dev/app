'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { pageCss } from '@/components/ui/page';
import { Addr } from '@/components/ui/rec-line';
import { sendJson } from '@/lib/client-api';
import { getV3Token, preloadRecaptcha, renderV2 } from '@/lib/recaptcha-client';
import type { RequestAvailability } from '@/lib/requests/availability';
import { normaliseName } from '../../claim/name-result';
import { useNameCheck } from '../../claim/use-name-check';
import { requestAnchor } from '../request-rows';
import { describedBy, Field, FormFoot, invalid, ReasonField, reasonProblem, NAME_REASON_HINT, SentPanel, type FormError } from './form-bits';
import s from './new-request.module.css';

type Human = { recaptchaToken: string } | { recaptchaV2Token: string; challengeToken?: string };
const RECAPTCHA_ERROR = "We couldn't load the human check. Reload the page and try again.";
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** What the live check says under the name. A free name is claimed, not asked for. */
function CheckLine({ name, check }: { name: string; check: ReturnType<typeof useNameCheck> }) {
  switch (check.kind) {
    case 'request':
      return (
        <p className={s.ok}>
          <span className={s.okDot} aria-hidden="true" />
          Available on request.
        </p>
      );
    case 'free':
      return (
        <p className={s.hint}>
          {name}.podu.dev is free, so no request is needed. <Link href={`/claim?name=${encodeURIComponent(name)}`}>Claim it now</Link>
        </p>
      );
    case 'taken':
      return <p className={s.hint}>Taken.</p>;
    case 'idle':
      return null;
    default:
      return <p className={s.hint}>{check.message}</p>;
  }
}

/**
 * New request › Reserved name: a request-only name (two letters, some common words) and a reason.
 * The name is checked live like on Claim; only a name the check says is "on request" can be sent. POST
 * /api/name-requests with the invisible reCAPTCHA v3 token, or the v2 checkbox when the API asks for it. Approval
 * reserves the pod for the requester.
 */
export function NameRequestForm({ initialName, availability, adminTest, siteUrl }: { initialName: string; availability: RequestAvailability; adminTest: boolean; siteUrl: string }) {
  const router = useRouter();
  const [name, setName] = useState(() => normaliseName(initialName).slice(0, 63));
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const [sent, setSent] = useState<string | null>(null);
  // The API asked for the v2 checkbox: its signed challenge goes back with the v2 token. `round` re-renders the box.
  const [challenge, setChallenge] = useState<{ token: string | null; round: number } | null>(null);
  const v2Box = useRef<HTMLDivElement>(null);
  const check = useNameCheck(name);

  const post = useRef<(human: Human) => Promise<void>>(async () => {});
  post.current = async (human: Human) => {
    setBusy(true);
    const r = await sendJson('/api/name-requests', 'POST', { name, reason: why.trim(), ...human });
    setBusy(false);
    if (r.ok) {
      setChallenge(null);
      setSent(name);
      router.refresh();
      return;
    }
    if (r.status === 400 && r.body.challenge === 'v2') setChallenge((c) => ({ token: str(r.body.challengeToken), round: (c?.round ?? 0) + 1 }));
    else setChallenge(null);
    setError({ field: null, message: r.error ?? '' });
  };

  // Render the v2 checkbox when asked; solving it sends the request again with its token.
  useEffect(() => {
    const box = v2Box.current;
    if (!challenge || !box) return;
    let active = true;
    const slot = document.createElement('div');
    box.appendChild(slot);
    renderV2(slot)
      .then((token) => {
        if (active) void post.current(challenge.token ? { recaptchaV2Token: token, challengeToken: challenge.token } : { recaptchaV2Token: token });
      })
      .catch(() => {
        if (active) setError({ field: null, message: RECAPTCHA_ERROR });
      });
    return () => {
      active = false;
      slot.remove();
    };
  }, [challenge]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || availability.kind !== 'open') return;
    if (!name) return setError({ field: 'nr-name', message: 'Enter a name.' });
    if (check.kind === 'free') return setError({ field: 'nr-name', message: 'That name is free. Claim it now.' });
    if (check.kind === 'taken') return setError({ field: 'nr-name', message: 'Taken.' });
    if (check.kind === 'reserved' || check.kind === 'invalid') return setError({ field: 'nr-name', message: check.message });
    const whyError = reasonProblem(why);
    if (whyError) return setError({ field: 'nr-why', message: whyError });
    if (challenge) return setError({ field: null, message: "Tick the box to confirm you're human." });
    setError(null);
    setBusy(true);
    let token: string;
    try {
      token = await getV3Token('name_request');
    } catch {
      setBusy(false);
      return setError({ field: null, message: RECAPTCHA_ERROR });
    }
    await post.current({ recaptchaToken: token });
  };

  if (sent)
    return (
      <SentPanel
        anchor={requestAnchor('name', sent)}
        what={
          <>
            You asked for <Addr name={sent} />. If it&apos;s approved, the pod is reserved for you and shows up in My Pods.
          </>
        }
        onAgain={() => {
          setSent(null);
          setName('');
          setWhy('');
        }}
      />
    );

  return (
    <form
      className={pageCss.panel}
      onSubmit={submit}
      onFocus={(e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) preloadRecaptcha();
      }}
      noValidate
      aria-label="Request a reserved name"
    >
      <div className={`${pageCss.panelBody} ${s.body}`}>
        <Field id="nr-name" label="Name" hint="Two-letter names and some common words are available on request." error={error}>
          <span className={s.nameBox}>
            <input
              id="nr-name"
              className={s.nameInput}
              value={name}
              onChange={(e) => setName(normaliseName(e.target.value).slice(0, 63))}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              inputMode="url"
              maxLength={63}
              placeholder="ab"
              aria-invalid={invalid('nr-name', error)}
              aria-describedby={[describedBy('nr-name', true, error), 'nr-check'].filter(Boolean).join(' ')}
            />
            <span className={s.suffix} aria-hidden="true">
              .podu.dev
            </span>
          </span>
          <div id="nr-check" className={s.check} aria-live="polite">
            {name && <CheckLine name={name} check={check} />}
          </div>
        </Field>
        <ReasonField id="nr-why" value={why} onChange={setWhy} error={error} hint={NAME_REASON_HINT} placeholder="What you'll host on it, and why this name" />
        {challenge && <div ref={v2Box} className={s.v2} data-testid="recaptcha-v2" />}
        <p className={s.small}>
          By sending the request, you agree to the <a href={`${siteUrl}/terms`}>Terms</a> and the <a href={`${siteUrl}/acceptable-use`}>Acceptable Use Policy</a>.
        </p>
        <p className={s.notice}>
          Protected by reCAPTCHA. Google&apos;s <a href="https://policies.google.com/privacy">Privacy Policy</a> and <a href="https://policies.google.com/terms">Terms</a>{' '}
          apply.
        </p>
      </div>
      <FormFoot busy={busy} availability={availability} adminTest={adminTest} formError={error} />
    </form>
  );
}
