'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { Callout } from '@/components/ui/callout';
import { mxValue } from '@/lib/pods/records';
import type { RequestAvailability } from '@/lib/requests/availability';
import { MX_NEEDS_SERVER, onARecords } from '@/lib/requests/mx-rules';
import { EmailAuthForm } from './email-auth-form';
import { requestMx } from './pod-api';
import { MxRemove, MxRequestForm, RequestSentNote } from './pod-forms';
import type { PatchPod } from './pod-patch';
import { currentEdit, currentMx, currentTarget, hasEmailAuth, isEmailAuthTxt, withoutEmailAuthKeep, type MxItem } from './pod-view';
import { RequestHistory, type RequestEntry } from './request-history';
import { usePodSave } from './use-pod-save';
import s from './pod.module.css';

type Panel = 'none' | 'auth' | 'request';

/**
 * Email on this pod: MX records only after a person approves a request, and only next to A records.
 * With approved MX records: the mail servers, SPF/DMARC/DKIM (email-auth-form) and Remove. Otherwise the request form,
 * or why there is none. Once a request is sent the confirmation stays, also after the refresh brings the open request
 * in. When this user can't send requests now (early access, banned), the reason shows instead of the request button.
 * The pod's email requests and their decisions follow.
 */
export function EmailSection({ pod, login, requests, availability }: { pod: PatchPod; login: string; requests: RequestEntry[]; availability: RequestAvailability }) {
  const router = useRouter();
  const [panel, setPanel] = useState<Panel>('none');
  const [sent, setSent] = useState(false);
  const { notice, save } = usePodSave(pod.name);
  const triggers = useRef<Partial<Record<Panel, HTMLButtonElement | null>>>({});
  const refocus = useRef<Panel>('none');
  useEffect(() => {
    if (panel !== 'none' || refocus.current === 'none') return;
    triggers.current[refocus.current]?.focus();
    refocus.current = 'none';
  }, [panel]);
  const mx = currentMx(pod.records);
  const keep = currentEdit(pod);
  const target = currentTarget(pod.records);
  const open = requests.some((r) => r.status === 'open');
  const mailable = onARecords(pod);
  // The SPF, DMARC and DKIM form's own records; a custom mail-policy record (like _mta-sts) is not one of them.
  const authSet = keep.txt.some(isEmailAuthTxt) || !!keep.dkimCname?.length;
  const close = () => {
    refocus.current = panel;
    setPanel('none');
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || panel === 'none') return;
    e.stopPropagation();
    close();
  };
  const sendMx = async (v: { mailServers: MxItem[]; provider: string; reason: string }) => {
    const r = await requestMx({ podName: pod.name, ...v });
    if (!r.ok) return r.error;
    setSent(true);
    setPanel('none');
    router.refresh();
    return null;
  };
  const trigger = (which: Panel) => (el: HTMLButtonElement | null) => {
    triggers.current[which] = el;
  };

  return (
    <div className={s.stack} onKeyDown={onKey}>
      <p className={s.small}>
        Want <span className={`${s.mono} ${s.ink}`}>you@{pod.name}.podu.dev</span>? Ask for MX records. SPF, DMARC and DKIM unlock once MX is
        approved.
      </p>
      {mx.length > 0 ? (
        <>
          <Callout tone="ok" title="Email is on.">
            Mail goes to <span className={s.mono}>{mx.map(mxValue).join(', ')}</span>.
          </Callout>
          {panel === 'auth' ? (
            <EmailAuthForm
              name={pod.name}
              login={login}
              target={target}
              keep={keep}
              mx={mx}
              onSave={async (body) => {
                const err = await save(body);
                if (!err) close();
                return err;
              }}
              onCancel={close}
            />
          ) : (
            <div className={s.row}>
              <button ref={trigger('auth')} type="button" className={`${btn.secondary} ${btn.sm}`} aria-expanded={false} onClick={() => setPanel('auth')}>
                {authSet ? 'Edit SPF, DMARC and DKIM' : 'Add SPF, DMARC and DKIM'}
              </button>
            </div>
          )}
          <MxRemove mx={mx} emailAuth={hasEmailAuth(pod)} onRemove={() => save({ host: 'server', target, ...withoutEmailAuthKeep(keep), mx: [] }, 'Email records removed.')} />
        </>
      ) : sent ? (
        <RequestSentNote />
      ) : !mailable ? (
        <Callout>{MX_NEEDS_SERVER}</Callout>
      ) : open ? (
        <Callout icon="inbox">Your email (MX) request is open. We check it by hand, usually within a day, and email you.</Callout>
      ) : availability.kind !== 'open' ? (
        <Callout>{availability.reason}</Callout>
      ) : panel === 'request' ? (
        <MxRequestForm onSend={sendMx} onCancel={close} />
      ) : (
        <div className={s.row}>
          <button ref={trigger('request')} type="button" className={`${btn.secondary} ${btn.sm}`} aria-expanded={false} onClick={() => setPanel('request')}>
            Request email (MX)
          </button>
        </div>
      )}
      <p role="status" aria-live="polite" className={s.statusLine}>
        {notice}
      </p>
      <RequestHistory title="Email requests" items={requests} />
    </div>
  );
}
