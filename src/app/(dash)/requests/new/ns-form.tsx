'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Callout } from '@/components/ui/callout';
import { pageCss } from '@/components/ui/page';
import { Addr } from '@/components/ui/rec-line';
import { sendJson } from '@/lib/client-api';
import { requestAnchor } from '../request-rows';
import { describedBy, Field, FormFoot, invalid, ReasonField, reasonProblem, RECORD_REASON_HINT, Select, SentPanel, type FormError } from './form-bits';
import type { RequestFormProps } from './mx-form';
import { parseNsLines } from './parse';
import s from './new-request.module.css';

/**
 * New request › Nameservers (NS): a pod, 2–6 nameservers and a reason, checked here with the API's rules and messages,
 * then POST /api/ns-requests (which also checks each nameserver resolves). Delegation replaces every other record, so
 * the warning comes first.
 */
export function NsRequestForm({ pods, initialPod, availability, adminTest }: RequestFormProps) {
  const router = useRouter();
  const [pod, setPod] = useState(pods.includes(initialPod) ? initialPod : (pods[0] ?? ''));
  const [ns, setNs] = useState('');
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const [sent, setSent] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || availability.kind !== 'open') return;
    const list = parseNsLines(ns);
    if (!list.ok) return setError({ field: 'ns-hosts', message: list.error });
    const whyError = reasonProblem(why);
    if (whyError) return setError({ field: 'ns-why', message: whyError });
    setError(null);
    setBusy(true);
    const r = await sendJson('/api/ns-requests', 'POST', { podName: pod, nameservers: list.value, reason: why.trim() });
    setBusy(false);
    if (!r.ok) return setError({ field: null, message: r.error ?? '' });
    setSent(pod);
    router.refresh();
  };

  if (sent)
    return (
      <SentPanel
        anchor={requestAnchor('ns', sent)}
        what={
          <>
            You asked for your own nameservers on <Addr name={sent} />.
          </>
        }
        onAgain={() => {
          setSent(null);
          setNs('');
          setWhy('');
        }}
      />
    );

  return (
    <form className={pageCss.panel} onSubmit={submit} noValidate aria-label="Request your own nameservers (NS)">
      <div className={`${pageCss.panelBody} ${s.body}`}>
        <Callout tone="warn" title="Delegation replaces every other record.">
          Once approved, Podu removes the pod&apos;s A, CNAME, TXT and MX records and your DNS provider answers for everything under it. Only ask if you run
          your own DNS. The pod keeps its records while we decide.
        </Callout>
        <Field id="ns-pod" label="Pod" error={error}>
          <Select id="ns-pod" value={pod} onChange={(e) => setPod(e.target.value)} aria-describedby={describedBy('ns-pod', false, error)}>
            {pods.map((p) => (
              <option key={p} value={p}>
                {p}.podu.dev
              </option>
            ))}
          </Select>
        </Field>
        <Field id="ns-hosts" label="Your nameservers" hint="One per line, 2 to 6. Each must already answer in DNS." error={error}>
          <textarea
            id="ns-hosts"
            className={`${s.textarea} ${s.mono}`}
            rows={3}
            value={ns}
            onChange={(e) => setNs(e.target.value)}
            placeholder={'ns1.example.com\nns2.example.com'}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            maxLength={1600}
            aria-invalid={invalid('ns-hosts', error)}
            aria-describedby={describedBy('ns-hosts', true, error)}
          />
        </Field>
        <ReasonField id="ns-why" value={why} onChange={setWhy} error={error} hint={RECORD_REASON_HINT} placeholder="Email and several sub-names for my project" />
      </div>
      <FormFoot busy={busy} availability={availability} adminTest={adminTest} formError={error} />
    </form>
  );
}
