'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { Callout } from '@/components/ui/callout';
import type { RequestAvailability } from '@/lib/requests/availability';
import { requestNameservers } from './pod-api';
import { NsForm, RequestSentNote } from './pod-forms';
import { RequestHistory, type RequestEntry } from './request-history';
import s from './pod.module.css';

export function NsSection({
  name,
  delegated,
  nameservers,
  requests,
  availability,
}: {
  name: string;
  delegated: boolean;
  nameservers: string[];
  requests: RequestEntry[];
  availability: RequestAvailability;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    button.current?.focus();
  }, [open]);
  const pending = requests.some((r) => r.status === 'open');
  const close = () => {
    refocus.current = true;
    setOpen(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !open) return;
    e.stopPropagation();
    close();
  };
  const send = async (v: { nameservers: string[]; reason: string }) => {
    const r = await requestNameservers({ podName: name, ...v });
    if (!r.ok) return r.error;
    setSent(true);
    setOpen(false);
    router.refresh();
    return null;
  };
  return (
    <div className={s.stack} onKeyDown={onKey}>
      {delegated ? (
        <Callout title="This pod uses its own nameservers:">
          <span className={s.mono}>{nameservers.join(', ')}</span>. Your DNS provider answers for everything under {name}.podu.dev.
        </Callout>
      ) : (
        <Callout tone="warn" title="Delegation replaces every other record.">
          Once approved, Podu removes this pod&apos;s A, CNAME, TXT and MX records and your DNS provider answers for everything under {name}.podu.dev. Only ask if
          you run your own DNS.
        </Callout>
      )}
      {sent ? (
        <RequestSentNote />
      ) : pending ? (
        <Callout icon="inbox">Your nameserver request is open. We check it by hand, usually within a day, and email you.</Callout>
      ) : availability.kind !== 'open' ? (
        <Callout>{availability.reason}</Callout>
      ) : open ? (
        <NsForm onSend={send} onCancel={close} />
      ) : (
        <div className={s.row}>
          <button ref={button} type="button" className={`${btn.secondary} ${btn.sm}`} aria-expanded={false} onClick={() => setOpen(true)}>
            {delegated ? 'Request new nameservers' : 'Request own nameservers'}
          </button>
        </div>
      )}
      <RequestHistory title="Nameserver requests" items={requests} />
    </div>
  );
}
