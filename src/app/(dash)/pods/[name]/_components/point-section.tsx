'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import btn from '@/components/button.module.css';
import field from '@/components/field.module.css';
import { buildEditRecords, TXT_SWITCH } from '@/lib/pods/records';
import { recogniseHost } from '@/lib/pods/recognise-host';
import { AT_LABEL, txtPreset } from '@/lib/pods/txt-presets';
import { requestAutoCheck } from './auto-check';
import { CLAIM_HOSTS, type ClaimHost } from './hosts';
import { ErrorLine, useSubmit } from './pod-forms';
import type { PointBody } from './pod-api';
import { PanelBody, PanelFoot } from './pod-panel';
import type { PatchPod } from './pod-patch';
import { currentEdit, currentMx, currentTarget, isEmailAuthTxt, isTargetHost } from './pod-view';
import { ON_ITS_WAY, usePodSave } from './use-pod-save';
import s from './pod.module.css';

const hostOf = (id: string): ClaimHost => CLAIM_HOSTS.find((h) => h.id === id) ?? CLAIM_HOSTS[0];

type RecordType = 'CNAME' | 'A';
const RECORD_TYPES: readonly { type: RecordType; text: string }[] = [
  { type: 'CNAME', text: 'A host name your host gives you' },
  { type: 'A', text: 'IPv4 address, up to 2, comma separated' },
];
const VALUE_LABEL: Record<RecordType, string> = { CNAME: 'CNAME target', A: "Your server's public IPv4 address" };

/** The host the form is on: `server` for A, else the host the CNAME value shows (`other` when none does). */
const hostFor = (type: RecordType, target: string): ClaimHost => hostOf(type === 'A' ? 'server' : recogniseHost(target));

/**
 * Where the pod points: a record type (CNAME or A, each a label card with a real radio inside) and one value. The host
 * is recognised from a CNAME value as it is typed; its hint and guide show under the field, and the API stores the same
 * host. The pod's TXT, DKIM CNAME and MX records go along unchanged; the same shared rules the API applies run first,
 * with its messages. The form spans the panel body and foot, so the submit button sits in the foot as in the design.
 */
export function PointForm(props: { pod: PatchPod; login: string; siteUrl: string; submitLabel: string; onSaved: (host: ClaimHost, target: string, pending: boolean) => void; onCancel?: () => void }) {
  const id = useId();
  const { pod } = props;
  const [type, setType] = useState<RecordType>(pod.host === 'server' ? 'A' : 'CNAME');
  const [target, setTarget] = useState(isTargetHost(pod.host) ? currentTarget(pod.records) : '');
  const { busy, error, setError, run } = useSubmit();
  const { save } = usePodSave(pod.name);
  const pickerRef = useRef<HTMLFieldSetElement>(null);
  const host = hostFor(type, target);
  const keep = currentEdit(pod);
  // TXT on the pod name sits next to A records only: say so as soon as CNAME is picked, not only on Save.
  const atTxt = keep.txt.some((t) => (txtPreset(t.preset)?.where === 'at' || (t.preset === 'custom' && t.name === AT_LABEL)) && !isEmailAuthTxt(t));
  const switchBlocked = type === 'CNAME' && atTxt;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (switchBlocked) {
      setError('');
      pickerRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
      return;
    }
    const value = target.trim();
    const saved = hostFor(type, value);
    const body: PointBody = { host: saved.id, target: value, txt: keep.txt, ...(keep.dkimCname ? { dkimCname: keep.dkimCname } : {}) };
    const checked = buildEditRecords(body, currentMx(pod.records), { login: props.login, podName: pod.name }, pod.records);
    if (!checked.ok) return setError(checked.error);
    void run(() => save(body, 'Saved.', (pending) => props.onSaved(saved, body.target, pending)));
  };

  const describedBy = `${id}-hint${error ? ` ${id}-err` : ''}`;
  const known = host.id !== 'other';
  return (
    <form onSubmit={submit} noValidate aria-label={`Point ${pod.name}.podu.dev`}>
      <PanelBody>
        <fieldset ref={pickerRef} className={s.hosts} aria-describedby={switchBlocked ? `${id}-switch` : undefined}>
          <legend className={s.legend}>Record type</legend>
          <div className={s.choices}>
            {RECORD_TYPES.map((r) => (
              <label key={r.type} className={s.choice}>
                <input
                  type="radio"
                  name={`${id}-type`}
                  value={r.type}
                  checked={type === r.type}
                  onChange={() => setType(r.type)}
                  aria-labelledby={`${id}-${r.type}`}
                  aria-describedby={`${id}-${r.type}-text`}
                />
                <span className={s.choiceText}>
                  <span id={`${id}-${r.type}`} className={s.choiceName}>
                    {r.type}
                  </span>
                  <span id={`${id}-${r.type}-text`} className={s.choiceSub}>
                    {r.text}
                  </span>
                </span>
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
            {VALUE_LABEL[type]}
          </label>
          <input
            id={`${id}-target`}
            className={`${field.input} ${s.mono}`}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={type === 'A' ? host.placeholder : hostOf('other').placeholder}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={253}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
          />
          <p id={`${id}-hint`} className={field.hint} aria-live="polite">
            {type === 'CNAME' && known && <b className={s.ink}>Looks like {host.label}. </b>}
            {host.hint}{' '}
            <a href={`${props.siteUrl}/guides${host.guide ? `/${host.guide}` : ''}`} target="_blank" rel="noopener noreferrer">
              {host.guide ? 'Step-by-step guide' : 'Host guides'}
              <span className="sr-only">{host.guide ? ` for ${host.label}` : ''} (opens in a new tab)</span>
              <span aria-hidden="true"> ↗</span>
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

/**
 * Point it: open while the pod is reserved (the design's main panel); once pointed it shows where it points and
 * "Change where it points". After a save the next step at the host stays on screen (the refresh updates the rest).
 */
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
    // Check now runs once by itself once DNS has the change; while it is still on its way a check would only say so.
    if (!pending) requestAutoCheck(props.pod.name, host.id);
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
          {delegated && (
            <p className={s.small}>This pod uses its own nameservers. Point it at a host and Podu answers for it again; the nameservers go.</p>
          )}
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
