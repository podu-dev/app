'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import btn from '@/components/button.module.css';
import field from '@/components/field.module.css';
import { buildEditRecords, TXT_SWITCH } from '@/lib/pods/records';
import { AT_LABEL, txtPreset } from '@/lib/pods/txt-presets';
import { CLAIM_HOSTS, type ClaimHost } from './hosts';
import { ErrorLine, useSubmit } from './pod-forms';
import type { PointBody } from './pod-api';
import { PanelBody, PanelFoot } from './pod-panel';
import type { PatchPod } from './pod-patch';
import { currentEdit, currentMx, currentTarget, isEmailAuthTxt, isTargetHost, type TargetHost } from './pod-view';
import { ON_ITS_WAY, usePodSave } from './use-pod-save';
import s from './pod.module.css';

const hostOf = (id: string): ClaimHost => CLAIM_HOSTS.find((h) => h.id === id) ?? CLAIM_HOSTS[0];
const choiceLabel = (h: ClaimHost) => (h.id === 'server' ? 'Own server (A)' : h.label);

export function PointForm(props: { pod: PatchPod; login: string; siteUrl: string; submitLabel: string; onSaved: (host: ClaimHost, target: string, pending: boolean) => void; onCancel?: () => void }) {
  const id = useId();
  const { pod } = props;
  const [hostId, setHostId] = useState<TargetHost>(isTargetHost(pod.host) ? pod.host : 'vercel');
  const [target, setTarget] = useState(isTargetHost(pod.host) ? currentTarget(pod.records) : '');
  const { busy, error, setError, run } = useSubmit();
  const { save } = usePodSave(pod.name);
  const pickerRef = useRef<HTMLFieldSetElement>(null);
  const host = hostOf(hostId);
  const keep = currentEdit(pod);
  const atTxt = keep.txt.some((t) => (txtPreset(t.preset)?.where === 'at' || (t.preset === 'custom' && t.name === AT_LABEL)) && !isEmailAuthTxt(t));
  const switchBlocked = hostId !== 'server' && atTxt;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (switchBlocked) {
      setError('');
      pickerRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
      return;
    }
    const body: PointBody = { host: hostId, target: target.trim(), txt: keep.txt, ...(keep.dkimCname ? { dkimCname: keep.dkimCname } : {}) };
    const checked = buildEditRecords(body, currentMx(pod.records), { login: props.login, podName: pod.name }, pod.records);
    if (!checked.ok) return setError(checked.error);
    void run(() => save(body, 'Saved.', (pending) => props.onSaved(host, body.target, pending)));
  };

  const describedBy = `${id}-hint${error ? ` ${id}-err` : ''}`;
  return (
    <form onSubmit={submit} noValidate aria-label={`Point ${pod.name}.podu.dev`}>
      <PanelBody>
        <fieldset ref={pickerRef} className={s.hosts} aria-describedby={switchBlocked ? `${id}-switch` : undefined}>
          <legend className={s.legend}>Where does your project live?</legend>
          <div className={s.choices}>
            {CLAIM_HOSTS.map((h) => (
              <label key={h.id} className={s.choice}>
                <input type="radio" name={`${id}-host`} value={h.id} checked={hostId === h.id} onChange={() => setHostId(h.id)} />
                <span className={s.choiceText}>{choiceLabel(h)}</span>
              </label>
            ))}
          </div>
          {switchBlocked && (
            <p id={`${id}-switch`} className={field.error} role="alert">
              {TXT_SWITCH}
            </p>
          )}
        </fieldset>
        <div className={s.field}>
          <label className={field.label} htmlFor={`${id}-target`}>
            {host.targetLabel}
          </label>
          <input
            id={`${id}-target`}
            className={`${field.input} ${s.mono}`}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={host.placeholder}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={253}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
          />
          <p id={`${id}-hint`} className={field.hint}>
            {host.hint}{' '}
            <a href={`${props.siteUrl}/guides/${host.guide}`} target="_blank" rel="noopener noreferrer">
              Step-by-step {host.label} guide<span aria-hidden="true"> ↗</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
          <ErrorLine id={`${id}-err`} error={error} />
        </div>
      </PanelBody>
      <PanelFoot>
        <span className={`${s.small} ${s.footNote}`}>You can change the host later. Old records are replaced, not stacked.</span>
        <div className={s.formActions}>
          {props.onCancel && (
            <button type="button" className={btn.ghost} onClick={props.onCancel}>
              Cancel
            </button>
          )}
          <button type="submit" className={`${btn.primary} ${s.wrapBtn}`} disabled={busy}>
            {busy ? 'Saving…' : props.submitLabel}
          </button>
        </div>
      </PanelFoot>
    </form>
  );
}

export function PointSection(props: { pod: PatchPod; login: string; siteUrl: string; reserved: boolean }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<{ host: ClaimHost; target: string; pending: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    button.current?.focus();
  }, [open]);
  const close = () => {
    refocus.current = true;
    setOpen(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || props.reserved) return;
    e.stopPropagation();
    close();
  };
  const saved = (host: ClaimHost, target: string, pending: boolean) => {
    setDone({ host, target, pending });
    if (!props.reserved) close();
  };
  const showForm = props.reserved || open;
  const delegated = props.pod.host === 'ns';
  const status = (
    <div role="status" aria-live="polite" className={s.small}>
      {done && (
        <>
          <b className={s.ink}>
            {done.pending ? `${ON_ITS_WAY} ` : 'Saved. '}
            {props.pod.name}.podu.dev points at <span className={s.mono}>{done.target}</span>.
          </b>{' '}
          Next: {done.host.next}
        </>
      )}
    </div>
  );
  return (
    <div onKeyDown={onKey}>
      {showForm ? (
        <>
          <PointForm
            pod={props.pod}
            login={props.login}
            siteUrl={props.siteUrl}
            submitLabel={props.reserved ? `Point ${props.pod.name}` : 'Save change'}
            onSaved={saved}
            onCancel={props.reserved ? undefined : close}
          />
          {done && <PanelFoot>{status}</PanelFoot>}
        </>
      ) : (
        <PanelBody>
          <p className={s.small}>
            {delegated
              ? 'This pod uses its own nameservers. Point it at a host and Podu answers for it again; the nameservers go.'
              : 'Pick another host or paste a new value. Old records are replaced, not stacked.'}
          </p>
          <div className={s.row}>
            <button
              ref={button}
              type="button"
              className={`${btn.secondary} ${btn.sm}`}
              aria-expanded={false}
              onClick={() => {
                setDone(null);
                setOpen(true);
              }}
            >
              {delegated ? 'Point it at a host instead' : 'Change where it points'}
            </button>
          </div>
          {status}
        </PanelBody>
      )}
    </div>
  );
}
