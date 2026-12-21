'use client';

import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import btn from '@/components/button.module.css';
import { Switch } from '@/components/ui/switch';
import { sendJson } from '@/lib/client-api';
import {
  AUDIENCES,
  BODY_MAX,
  KINDS,
  LINK_TEXT_MAX,
  LINK_URL_MAX,
  TITLE_MAX,
  TONES,
  WHERES,
  announcementErrors,
  type AnnouncementField,
} from '@/lib/announcements/rules';
import { EMPTY_FORM, charCount, oneLine, payloadOf, type FormValues } from './form-values';
import { KIND_LABEL, TONE_LABEL, WHERE_CHOICE, WHO_LABEL } from './labels';
import { AnnouncementPreview } from './preview';
import s from './announcements.module.css';
import ops from '../ops.module.css';

const LIST = '/admin/announcements';
type Errors = Partial<Record<AnnouncementField, string>>;
const FIELD_NAMES = new Set<string>(Object.keys(EMPTY_FORM));

/** The server's per-field messages, keeping only the form's own fields. */
function fieldsOf(body: Record<string, unknown>): Errors {
  const raw = body.fields;
  if (!raw || typeof raw !== 'object') return {};
  const out: Errors = {};
  for (const [k, v] of Object.entries(raw)) if (FIELD_NAMES.has(k) && typeof v === 'string') out[k as AnnouncementField] = v;
  return out;
}

type ChoiceProps<T extends string> = { legend: string; name: string; options: readonly T[]; labels: Record<T, string>; value: T; onChange: (v: T) => void; disabled: boolean; hint?: string; hintId?: string };

/** A row of radio cards in a fieldset. */
function Choices<T extends string>({ legend, name, options, labels, value, onChange, disabled, hint, hintId }: ChoiceProps<T>) {
  return (
    <fieldset className={s.set} aria-describedby={hint ? hintId : undefined}>
      <legend className={s.legend}>{legend}</legend>
      <div className={s.choices}>
        {options.map((o) => (
          <label key={o} className={s.choice}>
            <input type="radio" name={name} value={o} checked={value === o} onChange={() => onChange(o)} disabled={disabled} />
            {labels[o]}
          </label>
        ))}
      </div>
      {hint && (
        <p id={hintId} className={ops.hint}>
          {hint}
        </p>
      )}
    </fieldset>
  );
}

/**
 * New and Edit announcement: the fields, a live preview, and Save. The same rules as the server run first in the
 * browser; the server's per-field messages show next to their fields too. Dates are typed and sent in UTC.
 */
export function AnnouncementForm({ id: editId, initial = EMPTY_FORM }: { id?: number; initial?: FormValues }) {
  const id = useId();
  const router = useRouter();
  const [v, setV] = useState<FormValues>(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => {
    setV((cur) => ({ ...cur, [key]: value }));
    setErrors((cur) => {
      if (!cur[key]) return cur;
      const next = { ...cur };
      delete next[key];
      return next;
    });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const payload = payloadOf(v);
    const local = announcementErrors(payload) as Errors & { form?: string };
    const { form: localForm, ...localFields } = local;
    if (Object.keys(local).length > 0) {
      setErrors(localFields);
      setFormError(localForm ?? 'Check the fields marked below.');
      return;
    }
    setBusy(true);
    setErrors({});
    setFormError(null);
    const r = editId === undefined ? await sendJson('/api/admin/announcements', 'POST', payload) : await sendJson(`/api/admin/announcements/${editId}`, 'PATCH', payload);
    if (r.ok) {
      router.push(LIST);
      router.refresh();
      return;
    }
    setBusy(false);
    const fields = fieldsOf(r.body);
    setErrors(fields);
    setFormError(Object.keys(fields).length > 0 ? 'Check the fields marked below.' : r.error);
  };

  const errId = (f: AnnouncementField) => `${id}-${f}-err`;
  const describe = (f: AnnouncementField, ...more: (string | false | undefined)[]) => [...more, errors[f] && errId(f)].filter(Boolean).join(' ') || undefined;
  const fieldError = (f: AnnouncementField) =>
    errors[f] ? (
      <p id={errId(f)} className={ops.err}>
        {errors[f]}
      </p>
    ) : null;
  const invalid = (f: AnnouncementField) => (errors[f] ? true : undefined);
  const webNote = v.where !== 'dash';

  return (
    <div className={s.layout}>
      <form className={`${ops.panel} ${s.form}`} aria-labelledby={`${id}-h`} onSubmit={(e) => void submit(e)} noValidate>
        <div className={ops.panelHead}>
          <h2 id={`${id}-h`} className={ops.h3}>
            Message
          </h2>
        </div>
        <div className={ops.panelBody}>
          <Choices legend="Kind" name={`${id}-kind`} options={KINDS} labels={KIND_LABEL} value={v.kind} onChange={(x) => set('kind', x)} disabled={busy} />
          <Choices legend="Tone" name={`${id}-tone`} options={TONES} labels={TONE_LABEL} value={v.tone} onChange={(x) => set('tone', x)} disabled={busy} />

          <div className={ops.field}>
            <div className={s.labelRow}>
              <label htmlFor={`${id}-title`} className={ops.label}>
                Title
              </label>
              <span id={`${id}-title-count`} className={s.count}>
                {charCount(v.title)}/{TITLE_MAX}
              </span>
            </div>
            <input
              id={`${id}-title`}
              className={ops.input}
              value={v.title}
              onChange={(e) => set('title', oneLine(e.target.value))}
              autoComplete="off"
              aria-invalid={invalid('title')}
              aria-describedby={describe('title', `${id}-title-count`)}
              disabled={busy}
            />
            {fieldError('title')}
          </div>

          <div className={ops.field}>
            <div className={s.labelRow}>
              <label htmlFor={`${id}-body`} className={ops.label}>
                Text
              </label>
              <span id={`${id}-body-count`} className={s.count}>
                {charCount(v.body)}/{BODY_MAX}
              </span>
            </div>
            <textarea
              id={`${id}-body`}
              className={`${ops.input} ${s.textarea}`}
              value={v.body}
              onChange={(e) => set('body', oneLine(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
              }}
              rows={3}
              aria-invalid={invalid('body')}
              aria-describedby={describe('body', `${id}-body-hint`, `${id}-body-count`)}
              disabled={busy}
            />
            <p id={`${id}-body-hint`} className={ops.hint}>
              Optional. One paragraph of plain text.
            </p>
            {fieldError('body')}
          </div>

          <div className={ops.formRow}>
            <div className={ops.field}>
              <label htmlFor={`${id}-ltext`} className={ops.label}>
                Link text
              </label>
              <input
                id={`${id}-ltext`}
                className={ops.input}
                value={v.linkText}
                onChange={(e) => set('linkText', oneLine(e.target.value))}
                maxLength={LINK_TEXT_MAX * 2}
                autoComplete="off"
                aria-invalid={invalid('linkText')}
                aria-describedby={describe('linkText')}
                disabled={busy}
              />
              {fieldError('linkText')}
            </div>
            <div className={ops.field}>
              <label htmlFor={`${id}-lurl`} className={ops.label}>
                Link address (https://)
              </label>
              <input
                id={`${id}-lurl`}
                className={ops.input}
                type="url"
                inputMode="url"
                value={v.linkUrl}
                onChange={(e) => set('linkUrl', oneLine(e.target.value))}
                maxLength={LINK_URL_MAX * 2}
                placeholder="https://"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-invalid={invalid('linkUrl')}
                aria-describedby={describe('linkUrl', `${id}-lurl-hint`)}
                disabled={busy}
              />
              <p id={`${id}-lurl-hint`} className={ops.hint}>
                Optional. Fill in both or neither.
              </p>
              {fieldError('linkUrl')}
            </div>
          </div>

          <Choices legend="Where" name={`${id}-where`} options={WHERES} labels={WHERE_CHOICE} value={v.where} onChange={(x) => set('where', x)} disabled={busy} />
          <Choices
            legend="Who"
            name={`${id}-who`}
            options={AUDIENCES}
            labels={WHO_LABEL}
            value={v.audience}
            onChange={(x) => set('audience', x)}
            disabled={busy}
            hint={webNote ? 'The website only shows messages for everyone.' : undefined}
            hintId={`${id}-who-hint`}
          />

          <div className={s.onRow}>
            <div>
              <p id={`${id}-on`} className={ops.label}>
                On
              </p>
              <p id={`${id}-on-hint`} className={ops.hint}>
                Off keeps it saved but hidden. The dates below limit when it shows.
              </p>
            </div>
            <Switch checked={v.enabled} onChange={(x) => set('enabled', x)} labelledBy={`${id}-on`} describedBy={`${id}-on-hint`} disabled={busy} />
          </div>

          <div className={ops.formRow}>
            <div className={ops.field}>
              <label htmlFor={`${id}-start`} className={ops.label}>
                Starts (UTC)
              </label>
              <input
                id={`${id}-start`}
                type="datetime-local"
                className={`${ops.input} ${s.date}`}
                value={v.startsAt}
                onChange={(e) => set('startsAt', e.target.value)}
                aria-invalid={invalid('startsAt')}
                aria-describedby={describe('startsAt', `${id}-dates-hint`)}
                disabled={busy}
              />
              {fieldError('startsAt')}
            </div>
            <div className={ops.field}>
              <label htmlFor={`${id}-end`} className={ops.label}>
                Ends (UTC)
              </label>
              <input
                id={`${id}-end`}
                type="datetime-local"
                className={`${ops.input} ${s.date}`}
                value={v.endsAt}
                onChange={(e) => set('endsAt', e.target.value)}
                aria-invalid={invalid('endsAt')}
                aria-describedby={describe('endsAt', `${id}-dates-hint`)}
                disabled={busy}
              />
              {fieldError('endsAt')}
            </div>
          </div>
          <p id={`${id}-dates-hint`} className={ops.hint}>
            Optional. Leave both empty to show it as long as it is on.
          </p>

          {v.kind === 'popup' && (
            <div className={ops.field}>
              <label className={s.check}>
                <input type="checkbox" checked={v.showOnce} onChange={(e) => set('showOnce', e.target.checked)} aria-describedby={`${id}-once-hint`} disabled={busy} />
                <span>Show once per person</span>
              </label>
              <p id={`${id}-once-hint`} className={ops.hint}>
                After Close it stays closed in that browser. Editing the message shows it once more.
              </p>
            </div>
          )}

          {formError && (
            <p className={ops.err} role="alert">
              {formError}
            </p>
          )}
        </div>
        <div className={ops.panelFoot}>
          <button type="submit" className={`${btn.primary} ${btn.sm}`} disabled={busy} aria-busy={busy || undefined}>
            {busy ? 'Saving…' : 'Save announcement'}
          </button>
          <Link href={LIST} className={`${btn.ghost} ${btn.sm}`}>
            Cancel
          </Link>
        </div>
      </form>
      <div className={s.previewCol}>
        <AnnouncementPreview values={v} />
      </div>
    </div>
  );
}
