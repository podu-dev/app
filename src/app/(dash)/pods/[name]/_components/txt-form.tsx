'use client';

import { useId, useState, type FormEvent } from 'react';
import field from '@/components/field.module.css';
import { MAX_AT_TXT, MAX_TXT_NAMES, TXT_AT_NEEDS_A, TXT_AT_NEEDS_POINT, TXT_LABEL_MAX } from '@/lib/pods/records';
import { SHARED_TXT_TTL_DAYS, sharedPreset } from '@/lib/pods/shared-presets';
import {
  AT_LABEL,
  CUSTOM_NAME_HELP,
  GHPAGES_NEEDS_GITHUB,
  parseCustomName,
  parseCustomValue,
  presetsFor,
  SHARED_VERIFY_PRESETS,
  txtPreset,
  type TxtPresetId,
} from '@/lib/pods/txt-presets';
import { TXT_VALUE_MAX } from '@/lib/pods/validate';
import { Actions, ErrorLine, focusOnMount, useSubmit, type Submit } from './pod-forms';
import { pointingOf, txtBody, type PatchPod } from './pod-patch';
import type { PatchBody } from './pod-api';
import { currentMx, currentTxt, fullTxtName, type TxtItem } from './pod-view';
import s from './pod.module.css';

type Choice = { id: string; title: string; shared?: string };

function shapeOf(pod: PatchPod) {
  const pointing = pointingOf(pod);
  return { a: pointing?.host === 'server', mx: currentMx(pod.records).length > 0, unpointed: pointing === null };
}

export const CUSTOM_UNDERSCORE_HELP = 'Use a name that starts with an underscore, like _myservice.';

export function txtChoices(pod: PatchPod, noShared = false): Choice[] {
  const own = presetsFor(shapeOf(pod), 'verify').map((p) => ({ id: p.id, title: p.title }));
  const shared = noShared ? [] : SHARED_VERIFY_PRESETS.map((p) => ({ id: p.id, title: `${p.title} (${p.name})`, shared: p.sharedId }));
  return [...own, ...shared];
}

const atUnavailable = (shape: ReturnType<typeof shapeOf>) => (shape.a ? null : shape.unpointed ? TXT_AT_NEEDS_POINT : TXT_AT_NEEDS_A);

type Checked = { ok: true; entry: TxtItem } | { ok: false; error: string; field: 'name' | 'value' };

function customEntry(pod: PatchPod, rawName: string, rawValue: string): Checked {
  const shape = shapeOf(pod);
  const name = parseCustomName(rawName, { mx: shape.mx });
  if (!name.ok) return { ok: false, error: name.error, field: 'name' };
  const noAt = name.name === AT_LABEL ? atUnavailable(shape) : null;
  if (noAt) return { ok: false, error: noAt, field: 'name' };
  const value = parseCustomValue(rawValue, name.name, { mx: shape.mx });
  if (!value.ok) return { ok: false, error: value.error, field: 'value' };
  return { ok: true, entry: { preset: 'custom', name: name.name, value: value.value } };
}

export function TxtForm(props: {
  pod: PatchPod;
  login: string;
  initial?: string;
  noShared?: boolean;
  onSave: Submit<PatchBody>;
  onShared: Submit<{ preset: string; value: string }>;
  onCancel: () => void;
}) {
  const id = useId();
  const choices = txtChoices(props.pod, props.noShared);
  const [choiceId, setChoiceId] = useState(() => choices.find((c) => c.id === props.initial)?.id ?? choices[0]?.id ?? '');
  const [value, setValue] = useState('');
  const [typedName, setTypedName] = useState('');
  const [badField, setBadField] = useState<'name' | 'value'>('value');
  const { busy, error, setError: setSubmitError, run } = useSubmit();
  const setError = (message: string, on: 'name' | 'value' = 'value') => {
    setBadField(on);
    setSubmitError(message);
  };
  const choice = choices.find((c) => c.id === choiceId);
  const preset = choice && !choice.shared ? txtPreset(choice.id) : undefined;
  const shared = choice?.shared ? sharedPreset(choice.shared) : undefined;
  const sharedInfo = SHARED_VERIFY_PRESETS.find((p) => p.id === choiceId);
  const custom = preset?.where === 'custom';
  const noGithub = preset?.id === 'ghpages' && !props.login;
  const recordName = shared ? (sharedInfo?.name ?? '') : preset && !custom ? fullTxtName(preset.name({ login: props.login }), props.pod.name) : '';
  const shape = shapeOf(props.pod);
  const noAt = atUnavailable(shape);
  const typedLabel = typedName.trim().toLowerCase();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBadField('value');
    if (shared) {
      const parsed = shared.parse(value, props.pod.name);
      if (!parsed.ok) return setError(parsed.error);
      return void run(() => props.onShared({ preset: shared.id, value: value.trim() }));
    }
    if (!preset) return;
    if (noGithub) return setError(GHPAGES_NEEDS_GITHUB);
    let entry: TxtItem;
    if (custom) {
      const c = customEntry(props.pod, typedName, value);
      if (!c.ok) return setError(c.error, c.field);
      entry = c.entry;
    } else {
      const parsed = preset.parse(value, { podName: props.pod.name });
      if (!parsed.ok) return setError(parsed.error);
      entry = { preset: preset.id as TxtPresetId, value: parsed.value };
    }
    const next = [...currentTxt(props.pod.txt), entry];
    const checked = txtBody(props.pod, props.login, next);
    if (!checked.ok) return setError(checked.error);
    void run(() => props.onSave(checked.body));
  };

  if (choices.length === 0) return null;
  const nameError = !!error && custom && badField === 'name';
  const valueError = !!error && !nameError;
  const describedBy = `${id}-hint${valueError ? ` ${id}-err` : ''}`;
  const limits = shape.a
    ? `Up to ${MAX_TXT_NAMES} names that start with an underscore and ${MAX_AT_TXT} values on the pod name. Each value can be up to ${TXT_VALUE_MAX} characters.`
    : `Up to ${MAX_TXT_NAMES} names that start with an underscore. Each value can be up to ${TXT_VALUE_MAX} characters.`;
  return (
    <form className={s.form} onSubmit={submit} noValidate aria-label="Add a TXT record">
      <div>
        <label className={field.label} htmlFor={`${id}-preset`}>
          What is it for?
        </label>
        <select
          ref={focusOnMount}
          id={`${id}-preset`}
          className={field.input}
          value={choiceId}
          onChange={(e) => {
            setChoiceId(e.target.value);
            setSubmitError('');
          }}
          aria-describedby={custom ? undefined : `${id}-name`}
        >
          {choices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        {!custom &&
          (noGithub ? (
            <p id={`${id}-name`} className={field.hint}>
              {GHPAGES_NEEDS_GITHUB}
            </p>
          ) : (
            <p id={`${id}-name`} className={s.nameChip}>
              <span>TXT name, set by what it is for:</span>
              <code>{recordName}</code>
            </p>
          ))}
      </div>
      {custom && (
        <div>
          <label className={field.label} htmlFor={`${id}-tname`}>
            TXT name
          </label>
          <input
            id={`${id}-tname`}
            className={`${field.input} ${s.mono}`}
            value={typedName}
            onChange={(e) => setTypedName(e.target.value)}
            placeholder="_myservice"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={2 * TXT_LABEL_MAX}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={`${id}-thelp${typedLabel ? ` ${id}-tfull` : ''}${nameError ? ` ${id}-err` : ''}`}
          />
          <p id={`${id}-thelp`} className={field.hint}>
            {noAt ? `${CUSTOM_UNDERSCORE_HELP} ${noAt}` : CUSTOM_NAME_HELP}
          </p>
          {typedLabel && (
            <p id={`${id}-tfull`} className={s.nameChip}>
              <span>Full name:</span>
              <code>{fullTxtName(typedLabel, props.pod.name)}</code>
            </p>
          )}
          {nameError && <ErrorLine id={`${id}-err`} error={error} />}
        </div>
      )}
      <div>
        <label className={field.label} htmlFor={`${id}-value`}>
          TXT value
        </label>
        <input
          id={`${id}-value`}
          className={`${field.input} ${s.mono}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={shared ? sharedInfo?.valueHint : preset?.valueHint}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={2 * TXT_VALUE_MAX}
          aria-invalid={valueError ? true : undefined}
          aria-describedby={describedBy}
        />
        <p id={`${id}-hint`} className={field.hint}>
          {shared
            ? `Paste the value ${shared.title} shows, like vc-domain-verify=${props.pod.name}.podu.dev,1a2b… It must name this pod. We remove it after ${SHARED_TXT_TTL_DAYS} days.`
            : limits}
        </p>
        {!nameError && <ErrorLine id={`${id}-err`} error={error} />}
      </div>
      <Actions busy={busy} label="Add record" busyLabel="Adding…" onCancel={props.onCancel} />
    </form>
  );
}
