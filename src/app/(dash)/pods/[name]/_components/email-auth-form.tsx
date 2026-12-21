'use client';

import { useId, useState, type FormEvent } from 'react';
import btn from '@/components/button.module.css';
import field from '@/components/field.module.css';
import { buildEditRecords, MAX_DKIM } from '@/lib/pods/records';
import { DKIM_SELECTORS, isDkimSelector, PICK_SELECTOR, type DkimSelector } from '@/lib/pods/txt-presets';
import { isSpf, SPF_MSG } from '@/lib/pods/txt-values';
import { TXT_VALUE_MAX } from '@/lib/pods/validate';
import type { PointBody } from './pod-api';
import { Actions, dkimPart, ErrorLine, useSubmit, type Submit } from './pod-forms';
import { isEmailAuthTxt, type EditKeep, type MxItem, type TxtItem } from './pod-view';
import { useRows } from './use-rows';
import s from './pod.module.css';

export { SPF_MSG };

type DkimKind = 'txt' | 'cname';
/** `selector` is '' until one is picked from DKIM_SELECTORS. */
type DkimRow = { selector: DkimSelector | ''; kind: DkimKind; value: string };
const EMPTY_DKIM: DkimRow = { selector: '', kind: 'txt', value: '' };

/** The form's starting rows: the pod's DKIM keys, TXT ones and CNAME ones, in stored order. */
function dkimRows(keep: EditKeep): DkimRow[] {
  const txt = keep.txt.flatMap((t): DkimRow[] => (t.preset === 'dkim' && t.selector ? [{ selector: t.selector, kind: 'txt', value: t.value }] : []));
  const cname = (keep.dkimCname ?? []).map((d): DkimRow => ({ selector: d.selector, kind: 'cname', value: d.target }));
  return [...txt, ...cname];
}

/**
 * SPF, DMARC and DKIM for a pod with approved email (MX) records: one SPF value on the pod name,
 * one DMARC value at `_dmarc`, and up to MAX_DKIM DKIM selectors, each a TXT key or a CNAME to the mail provider.
 * An empty field removes that record. The edit is checked with the API's own rules before it is sent.
 */
export function EmailAuthForm(props: {
  name: string;
  login: string;
  target: string;
  keep: EditKeep;
  mx: MxItem[];
  onSave: Submit<PointBody>;
  onCancel: () => void;
}) {
  const id = useId();
  const [spf, setSpf] = useState(() => props.keep.txt.find((t) => t.preset === 'spf')?.value ?? '');
  const [dmarc, setDmarc] = useState(() => props.keep.txt.find((t) => t.preset === 'dmarc')?.value ?? '');
  const dkim = useRows<DkimRow>(0, EMPTY_DKIM, { initial: dkimRows(props.keep), focusFirst: false });
  const { busy, error, setError, run } = useSubmit();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const spfValue = spf.trim();
    if (spfValue && !isSpf(spfValue)) return setError(SPF_MSG);
    const keys = dkim.rows.map((r) => r.value).filter((r) => r.selector || r.value.trim());
    const selectors = keys.map((k) => k.selector).filter(isDkimSelector);
    if (selectors.length !== keys.length) return setError(PICK_SELECTOR);
    const others = props.keep.txt.filter((t) => !isEmailAuthTxt(t));
    const txt: TxtItem[] = [
      ...others,
      ...(spfValue ? [{ preset: 'spf' as const, value: spfValue }] : []),
      ...(dmarc.trim() ? [{ preset: 'dmarc' as const, value: dmarc.trim() }] : []),
      ...keys.flatMap((k, i): TxtItem[] => (k.kind === 'txt' ? [{ preset: 'dkim', selector: selectors[i], value: k.value.trim() }] : [])),
    ];
    const cnames = keys.flatMap((k, i) => (k.kind === 'cname' ? [{ selector: selectors[i], target: k.value.trim() }] : []));
    const body: PointBody = { host: 'server', target: props.target, txt, ...dkimPart(cnames) };
    const checked = buildEditRecords(body, props.mx, { login: props.login, podName: props.name });
    if (!checked.ok) return setError(checked.error);
    void run(() => props.onSave(body));
  };

  const describedBy = (hint: string) => `${hint}${error ? ` ${id}-err` : ''}`;
  const invalid = error ? true : undefined;
  return (
    <form className={s.form} onSubmit={submit} noValidate aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className={s.h3}>
        Email authentication
      </h3>
      <p className={field.hint}>
        Your mail provider shows these records. They stay only while the pod has email (MX) records. Leave a field empty to remove that
        record.
      </p>
      <div>
        <label className={field.label} htmlFor={`${id}-spf`}>
          SPF on {props.name}.podu.dev
        </label>
        <input
          id={`${id}-spf`}
          className={`${field.input} ${s.mono}`}
          value={spf}
          onChange={(e) => setSpf(e.target.value)}
          placeholder="v=spf1 include:_spf.example.com ~all"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={TXT_VALUE_MAX + 1}
          aria-invalid={invalid}
          aria-describedby={describedBy(`${id}-spf-hint`)}
        />
        <p id={`${id}-spf-hint`} className={field.hint}>
          One value that starts with v=spf1.
        </p>
      </div>
      <div>
        <label className={field.label} htmlFor={`${id}-dmarc`}>
          DMARC on _dmarc.{props.name}.podu.dev
        </label>
        <input
          id={`${id}-dmarc`}
          className={`${field.input} ${s.mono}`}
          value={dmarc}
          onChange={(e) => setDmarc(e.target.value)}
          placeholder="v=DMARC1; p=none"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={TXT_VALUE_MAX + 1}
          aria-invalid={invalid}
          aria-describedby={describedBy(`${id}-dmarc-hint`)}
        />
        <p id={`${id}-dmarc-hint`} className={field.hint}>
          One value that starts with v=DMARC1.
        </p>
      </div>
      <fieldset className={s.set}>
        <legend className={s.setLegend}>DKIM keys (up to {MAX_DKIM})</legend>
        <p id={`${id}-dkim-hint`} className={field.hint}>
          Each key sits on &lt;selector&gt;._domainkey.{props.name}.podu.dev. Pick the selector your provider shows, then paste the TXT key
          (v=DKIM1; … p=…), or the host name if your provider gives a CNAME.
        </p>
        {dkim.rows.length > 0 && (
          <ul className={s.list}>
            {dkim.rows.map((r, i) => {
              const n = i + 1;
              const set = (patch: Partial<DkimRow>) => dkim.setRow(r.key, { ...r.value, ...patch });
              return (
                <li key={r.key} className={s.dkimRow}>
                  <div>
                    <label className={field.label} htmlFor={`${id}-sel-${r.key}`}>
                      Selector {n}
                    </label>
                    <select
                      ref={dkim.focusRef(r.key)}
                      id={`${id}-sel-${r.key}`}
                      className={`${field.input} ${s.mono}`}
                      value={r.value.selector}
                      onChange={(e) => set({ selector: e.target.value as DkimSelector | '' })}
                      aria-invalid={invalid}
                      aria-describedby={describedBy(`${id}-dkim-hint`)}
                    >
                      <option value="">Pick one</option>
                      {DKIM_SELECTORS.map((sel) => (
                        <option key={sel} value={sel}>
                          {sel}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={field.label} htmlFor={`${id}-kind-${r.key}`}>
                      Record type {n}
                    </label>
                    <select id={`${id}-kind-${r.key}`} className={field.input} value={r.value.kind} onChange={(e) => set({ kind: e.target.value as DkimKind })}>
                      <option value="txt">TXT key</option>
                      <option value="cname">CNAME target</option>
                    </select>
                  </div>
                  <div className={s.dkimValue}>
                    <label className={field.label} htmlFor={`${id}-key-${r.key}`}>
                      {r.value.kind === 'txt' ? `Key ${n}` : `CNAME target ${n}`}
                    </label>
                    <input
                      id={`${id}-key-${r.key}`}
                      className={`${field.input} ${s.mono}`}
                      value={r.value.value}
                      onChange={(e) => set({ value: e.target.value })}
                      placeholder={r.value.kind === 'txt' ? 'v=DKIM1; k=rsa; p=…' : 's1.dkim.example.net'}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      maxLength={TXT_VALUE_MAX + 1}
                      aria-invalid={invalid}
                      aria-describedby={describedBy(`${id}-dkim-hint`)}
                    />
                  </div>
                  <button type="button" className={`${btn.link} ${s.addRow}`} onClick={() => dkim.remove(i)} aria-label={`Remove DKIM key ${n}`}>
                    Remove
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {dkim.rows.length < MAX_DKIM && (
          <button ref={dkim.fallbackRef} type="button" className={`${btn.link} ${s.addRow}`} onClick={dkim.add}>
            Add DKIM key
          </button>
        )}
      </fieldset>
      <ErrorLine id={`${id}-err`} error={error} />
      <Actions busy={busy} label="Save email records" busyLabel="Saving…" onCancel={props.onCancel} />
    </form>
  );
}
