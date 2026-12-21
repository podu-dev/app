'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { sendJson } from '@/lib/client-api';
import { getV3Token, preloadRecaptcha, renderV2 } from '@/lib/recaptcha-client';
import type { DdnsStatus } from '@/lib/pods/ddns';
import { claimedOn } from './pod-view';
import { CopyButton } from './copy-button';
import { call } from './pod-api';
import { focusOnMount } from './pod-forms';
import s from './pod.module.css';

type Human = { recaptchaToken: string } | { recaptchaV2Token: string; challengeToken?: string };
const RECAPTCHA_ERROR = "We couldn't load the human check. Reload the page and try again.";
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const ddnsUrl = (name: string) => `/api/pods/${encodeURIComponent(name)}/ddns`;

/** The router settings and a curl line for a fresh token. Shown once, right after it is made. */
function Settings({ name, dashHost, token, tokenBlock }: { name: string; dashHost: string; token: string; tokenBlock: RefObject<HTMLDivElement | null> }) {
  const host = `${name}.podu.dev`;
  const curl = `curl -H "Authorization: Bearer ${token}" "https://${dashHost}/api/ddns"`;
  return (
    <div className={s.form}>
      {/* Focus lands here once a token is made, so a screen reader starts at "Copy the token now". */}
      <div ref={tokenBlock} tabIndex={-1} data-testid="ddns-token">
        <p className={s.statusLine}>Copy the token now. You won&apos;t see it again.</p>
        <p className={s.value}>{token}</p>
      </div>
      <div className={s.row}>
        <CopyButton text={token} label="Copy token" what="token" />
      </div>
      <h3 className={s.h3}>Router settings</h3>
      <ul className={s.list} aria-label="Router settings">
        <li className={s.small}>
          Service or protocol: <b className={s.ink}>DynDNS2</b> (sometimes called dyndns or Custom)
        </li>
        <li className={s.small}>
          Server: <span className={s.mono}>{dashHost}</span>
        </li>
        <li className={s.small}>
          User name: <span className={s.mono}>{name}</span>
        </li>
        <li className={s.small}>Password: the token</li>
        <li className={s.small}>
          Hostname: <span className={s.mono}>{host}</span>
        </li>
      </ul>
      <h3 className={s.h3}>From a script</h3>
      <p className={s.value}>{curl}</p>
      <div className={s.row}>
        <CopyButton text={curl} label="Copy command" what="command" />
      </div>
      <p className={s.small}>
        Run it every 5 to 10 minutes. It sets the address the call comes from; add <span className={s.mono}>?ip=203.0.113.10</span> to the URL to set
        another. Keep the token in the header, not in the URL: web logs can keep URLs. Always use https://, so the token never travels in plain text.
      </p>
    </div>
  );
}

/**
 * Automatic IP updates, under Point it: a router or a script updates the pod's single A record when a home address
 * changes. Turn on (or Regenerate) makes a token, shown once with the router settings; Turn off deletes it. Turning on
 * asks reCAPTCHA v3, with the v2 checkbox when the API asks for it. Shown only on A-record pods; with two A records it
 * says why it can't be used.
 */
export function DdnsSection({ name, aCount, status, dashHost }: { name: string; aCount: number; status: DdnsStatus; dashHost: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<{ token: string | null; round: number } | null>(null);
  const v2Box = useRef<HTMLDivElement>(null);
  const id = useId();
  // Regenerate and Turn off both cut the router off, so each asks first, inline.
  const [asking, setAsking] = useState<'regenerate' | 'off' | null>(null);
  // Turned off here: shows Turn on at once, before the refreshed page says so.
  const [turnedOff, setTurnedOff] = useState(false);
  // Once the server says off, its status drives the view again (updates turned on in another tab show as on).
  useEffect(() => {
    if (!status.enabled) setTurnedOff(false);
  }, [status.enabled]);
  const regenButton = useRef<HTMLButtonElement>(null);
  const offButton = useRef<HTMLButtonElement>(null);
  const tokenBlock = useRef<HTMLDivElement>(null);
  // Where focus goes once the next render is on screen: the button that opened the confirm (Regenerate/Turn on share
  // one), Turn off, or the new token.
  const [focusTo, setFocusTo] = useState<'regenerate' | 'off' | 'token' | null>(null);
  useEffect(() => {
    if (!focusTo) return;
    (focusTo === 'token' ? tokenBlock : focusTo === 'off' ? offButton : regenButton).current?.focus();
    setFocusTo(null);
  }, [focusTo]);
  const cancel = () => {
    setFocusTo(asking);
    setAsking(null);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !asking) return;
    // Point it closes on Escape too; this closes only the confirm.
    e.stopPropagation();
    cancel();
  };

  const post = useRef<(human: Human) => Promise<void>>(async () => {});
  post.current = async (human: Human) => {
    setBusy(true);
    const r = await sendJson(ddnsUrl(name), 'POST', human);
    setBusy(false);
    if (r.ok && str(r.body.token)) {
      setChallenge(null);
      setError('');
      setToken(str(r.body.token));
      setTurnedOff(false);
      setFocusTo('token');
      router.refresh();
      return;
    }
    if (r.status === 400 && r.body.challenge === 'v2') setChallenge((c) => ({ token: str(r.body.challengeToken), round: (c?.round ?? 0) + 1 }));
    else setChallenge(null);
    setError(r.error ?? '');
    setFocusTo('regenerate');
  };

  useEffect(() => {
    const box = v2Box.current;
    if (!challenge || !box) return;
    let active = true;
    const slot = document.createElement('div');
    box.appendChild(slot);
    renderV2(slot)
      .then((t) => {
        if (active) void post.current(challenge.token ? { recaptchaV2Token: t, challengeToken: challenge.token } : { recaptchaV2Token: t });
      })
      .catch(() => {
        if (active) setError(RECAPTCHA_ERROR);
      });
    return () => {
      active = false;
      slot.remove();
    };
  }, [challenge]);

  const turnOn = async () => {
    if (busy) return;
    setAsking(null);
    if (challenge) return setError("Tick the box to confirm you're human.");
    setError('');
    setBusy(true);
    let t: string;
    try {
      t = await getV3Token('ddns_token');
    } catch {
      setBusy(false);
      setFocusTo('regenerate');
      return setError(RECAPTCHA_ERROR);
    }
    await post.current({ recaptchaToken: t });
  };

  const turnOff = async () => {
    if (busy) return;
    setAsking(null);
    setBusy(true);
    setError('');
    const r = await call(ddnsUrl(name), { method: 'DELETE' });
    setBusy(false);
    if (!r.ok) {
      setFocusTo('off');
      return setError(r.error);
    }
    setToken(null);
    setTurnedOff(true);
    setFocusTo('regenerate');
    router.refresh();
  };

  const on = token !== null || (status.enabled && !turnedOff);
  return (
    <div className={s.stack} aria-labelledby="ddns-title" role="group">
      <h3 id="ddns-title" className={s.h3}>
        Automatic IP updates
      </h3>
      {aCount !== 1 ? (
        <p className={s.small}>
          For a home server whose address changes. It works with one A record; this pod has {aCount}. Point it at one IPv4 address to use it.
        </p>
      ) : (
        <>
          <p className={s.small}>
            Your router or a script can update the A record when your home address changes. Like any DNS record, it shows that address to anyone who looks
            it up.
          </p>
          {on && !token && (
            <p className={s.small}>
              On since {status.createdAt ? claimedOn(status.createdAt) : 'today'}. {status.lastUsedAt ? `Last used ${claimedOn(status.lastUsedAt)}.` : 'Not used yet.'}
            </p>
          )}
          {token && <Settings name={name} dashHost={dashHost} token={token} tokenBlock={tokenBlock} />}
          {challenge && <div ref={v2Box} className={s.v2} data-testid="recaptcha-v2" />}
          {asking ? (
            <div
              role="alertdialog"
              aria-labelledby={`${id}-ctitle`}
              aria-describedby={`${id}-cbody`}
              className={`${s.form} ${s.confirm}`}
              onKeyDown={onKey}
              onFocus={asking === 'regenerate' ? preloadRecaptcha : undefined}
            >
              <strong id={`${id}-ctitle`}>{asking === 'regenerate' ? 'Regenerate the token?' : 'Turn off automatic updates?'}</strong>
              <span id={`${id}-cbody`}>
                {asking === 'regenerate' ? "Your router's current token stops working at once." : 'Automatic updates stop until you turn them on again.'}
              </span>
              <div className={s.formActions}>
                <button type="button" className={btn.dangerFill} disabled={busy} onClick={() => void (asking === 'regenerate' ? turnOn() : turnOff())}>
                  {asking === 'regenerate' ? 'Regenerate' : 'Turn off'}
                </button>
                {/* Starts on the safe choice, so a stray Enter changes nothing. */}
                <button ref={focusOnMount} type="button" className={btn.secondary} onClick={cancel}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className={s.row} onFocus={preloadRecaptcha} onPointerEnter={preloadRecaptcha}>
              <button ref={regenButton} type="button" className={`${btn.secondary} ${btn.sm}`} disabled={busy} onClick={() => (on ? setAsking('regenerate') : void turnOn())}>
                {on ? 'Regenerate token' : 'Turn on'}
              </button>
              {on && (
                <button ref={offButton} type="button" className={`${btn.ghost} ${btn.sm}`} disabled={busy} onClick={() => setAsking('off')}>
                  Turn off
                </button>
              )}
            </div>
          )}
          {on && !asking && <p className={s.small}>Regenerate stops the old token at once.</p>}
          {error && (
            <p role="alert" className={s.statusLine}>
              {error}
            </p>
          )}
          <p className={s.small}>
            Protected by reCAPTCHA. Google&apos;s <a href="https://policies.google.com/privacy">Privacy Policy</a> and <a href="https://policies.google.com/terms">Terms</a> apply.
          </p>
        </>
      )}
    </div>
  );
}
