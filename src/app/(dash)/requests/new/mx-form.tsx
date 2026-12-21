'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { pageCss } from '@/components/ui/page';
import { Addr } from '@/components/ui/rec-line';
import { sendJson } from '@/lib/client-api';
import type { RequestAvailability } from '@/lib/requests/availability';
import { checkProviderName, PROVIDER_MAX } from '@/lib/requests/mx-rules';
import { requestAnchor } from '../request-rows';
import { describedBy, Field, FormFoot, invalid, ReasonField, reasonProblem, RECORD_REASON_HINT, Select, SentPanel, type FormError } from './form-bits';
import { parseMxLines } from './parse';
import s from './new-request.module.css';

/** The providers offered; "Other" asks for the name. */
export const MX_PROVIDERS = ['Microsoft 365', 'Google Workspace', 'Zoho Mail', 'Amazon SES (send only)'] as const;
const OTHER = 'other';

export type RequestFormProps = { pods: string[]; initialPod: string; availability: RequestAvailability; adminTest: boolean };

/**
 * New request › Email (MX): a pod on A records, the provider, the MX records it gives
 * you and a reason, checked here with the API's rules and messages, then POST /api/mx-requests.
 */
export function MxRequestForm({ pods, initialPod, availability, adminTest }: RequestFormProps) {
  const router = useRouter();
  const [pod, setPod] = useState(pods.includes(initialPod) ? initialPod : (pods[0] ?? ''));
  const [provider, setProvider] = useState<string>(MX_PROVIDERS[0]);
  const [other, setOther] = useState('');
  const [mx, setMx] = useState('');
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const [sent, setSent] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || availability.kind !== 'open') return;
    const lines = parseMxLines(mx);
    if (!lines.ok) return setError({ field: 'mx-records', message: lines.error });
    const named = checkProviderName(provider === OTHER ? other : provider);
    if (!named.ok) return setError({ field: provider === OTHER ? 'mx-other' : 'mx-provider', message: named.error });
    const whyError = reasonProblem(why);
    if (whyError) return setError({ field: 'mx-why', message: whyError });
    setError(null);
    setBusy(true);
    const r = await sendJson('/api/mx-requests', 'POST', { podName: pod, mailServers: lines.value, provider: named.provider, reason: why.trim() });
    setBusy(false);
    if (!r.ok) return setError({ field: null, message: r.error ?? '' });
    setSent(pod);
    router.refresh();
  };

  if (sent)
    return (
      <SentPanel
        anchor={requestAnchor('mx', sent)}
        what={
          <>
            You asked for email (MX) on <Addr name={sent} />.
          </>
        }
        onAgain={() => {
          setSent(null);
          setMx('');
          setWhy('');
        }}
      />
    );

  return (
    <form className={pageCss.panel} onSubmit={submit} noValidate aria-label="Request email (MX)">
      <div className={`${pageCss.panelBody} ${s.body}`}>
        <Field id="mx-pod" label="Pod" hint="Only pods on your own server (A records) can have email." error={error}>
          <Select id="mx-pod" value={pod} onChange={(e) => setPod(e.target.value)} aria-describedby={describedBy('mx-pod', true, error)}>
            {pods.map((p) => (
              <option key={p} value={p}>
                {p}.podu.dev
              </option>
            ))}
          </Select>
        </Field>
        <Field id="mx-provider" label="Email provider" error={error}>
          <Select id="mx-provider" value={provider} onChange={(e) => setProvider(e.target.value)} aria-invalid={invalid('mx-provider', error)} aria-describedby={describedBy('mx-provider', false, error)}>
            {MX_PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
            <option value={OTHER}>Other</option>
          </Select>
        </Field>
        {provider === OTHER && (
          <Field id="mx-other" label="Provider name" error={error}>
            <input
              id="mx-other"
              className={s.input}
              value={other}
              onChange={(e) => setOther(e.target.value)}
              maxLength={PROVIDER_MAX}
              autoComplete="off"
              aria-invalid={invalid('mx-other', error)}
              aria-describedby={describedBy('mx-other', false, error)}
            />
          </Field>
        )}
        <Field id="mx-records" label="MX records your provider gives you" hint="One per line, priority first, like 10 mx.example.com. Up to 5." error={error}>
          <textarea
            id="mx-records"
            className={`${s.textarea} ${s.mono}`}
            rows={3}
            value={mx}
            onChange={(e) => setMx(e.target.value)}
            placeholder="10 mx.example.com"
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            maxLength={1500}
            aria-invalid={invalid('mx-records', error)}
            aria-describedby={describedBy('mx-records', true, error)}
          />
        </Field>
        <ReasonField id="mx-why" value={why} onChange={setWhy} error={error} hint={RECORD_REASON_HINT} placeholder="Contact address for my portfolio" />
      </div>
      <FormFoot busy={busy} availability={availability} adminTest={adminTest} formError={error} />
    </form>
  );
}
