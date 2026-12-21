'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import btn from '@/components/button.module.css';
import field from '@/components/field.module.css';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { RowActions } from '@/components/ui/row-actions';
import type { SharedTxtEntry } from '@/lib/pods/shared-sync';
import { txtPreset } from '@/lib/pods/txt-presets';
import { TXT_VALUE_MAX } from '@/lib/pods/validate';
import { Actions, ErrorLine, focusOnMount, useSubmit } from './pod-forms';
import { PodPanel } from './pod-panel';
import { sameEntry, txtBody, type PatchPod } from './pod-patch';
import { claimedOn, currentTxt, txtItemOf, type TxtItem } from './pod-view';
import { useTxtAdder } from './txt-adder';
import { usePodSave } from './use-pod-save';
import { useRemoveConfirm } from './use-remove-confirm';
import s from './pod.module.css';

export type SyncKind = 'live' | 'waiting' | 'refused';
/** One record value with its sync state in words (built on the server: src/lib/pods/sync-state.ts). */
export type RecordItem = { name: string; type: string; value: string; syncKind: SyncKind; syncText: string };

const SYNC_CLASS: Record<SyncKind | 'shared', string> = { live: s.syncLive, waiting: s.syncWaiting, refused: s.syncRefused, shared: s.syncShared };

/** "5 min" for 300 seconds; seconds when it isn't whole minutes. */
export const ttlText = (sec: number) => (sec % 60 === 0 ? `${sec / 60} min` : `${sec} s`);

/** The TXT entry (preset form) a table row shows, or null when it isn't a TXT row or no preset makes it. */
function txtEntryOf(pod: PatchPod, row: RecordItem): TxtItem | null {
  if (row.type !== 'TXT') return null;
  const label = row.name === pod.name ? '@' : row.name.slice(0, -(pod.name.length + 1));
  const r = pod.txt.find((t) => t.name === label && t.value === row.value);
  return r ? txtItemOf(r) : null;
}

function Sync({ kind, text }: { kind: SyncKind | 'shared'; text: string }) {
  return (
    <span className={`${s.sync} ${SYNC_CLASS[kind]}`}>
      <i aria-hidden="true" />
      {text}
    </span>
  );
}

/** One table row: type, name, the value with its sync state and TTL under it, the row's actions. */
function Row(props: { type: string; name: string; value: React.ReactNode; meta: React.ReactNode; actions: React.ReactNode }) {
  return (
    <tr>
      <td>
        <span className={s.kbd}>{props.type}</span>
      </td>
      <td className={s.nameCell}>{props.name}</td>
      <td className={s.valueTd}>
        <div className={s.valueCell}>
          {props.value}
          <span className={s.meta}>{props.meta}</span>
        </div>
      </td>
      <td className={s.actionsCell}>{props.actions}</td>
    </tr>
  );
}

/** Edits the value of one TXT record; its name stays (it comes from what the record is for). */
function TxtEdit(props: { pod: PatchPod; login: string; entry: TxtItem; name: string; onSave: (txt: TxtItem[]) => Promise<string | null>; onCancel: () => void }) {
  const id = useId();
  const [value, setValue] = useState(props.entry.value);
  const { busy, error, setError, run } = useSubmit();
  const preset = txtPreset(props.entry.preset)!;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = preset.parse(value, { podName: props.pod.name });
    if (!parsed.ok) return setError(parsed.error);
    const next = currentTxt(props.pod.txt).map((t) => (sameEntry(t, props.entry) ? { ...t, value: parsed.value } : t));
    const checked = txtBody(props.pod, props.login, next);
    if (!checked.ok) return setError(checked.error);
    void run(() => props.onSave(next));
  };
  return (
    <form className={s.form} onSubmit={submit} noValidate aria-label={`Edit TXT record ${props.name}`}>
      <div>
        <label className={field.label} htmlFor={`${id}-value`}>
          TXT value
        </label>
        <input
          ref={focusOnMount}
          id={`${id}-value`}
          className={`${field.input} ${s.mono}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={2 * TXT_VALUE_MAX}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-name${error ? ` ${id}-err` : ''}`}
        />
        <p id={`${id}-name`} className={s.nameChip}>
          <span>{preset.title}, TXT name:</span>
          <code>{props.name}.podu.dev</code>
        </p>
        <ErrorLine id={`${id}-err`} error={error} />
      </div>
      <Actions busy={busy} label="Save value" busyLabel="Saving…" onCancel={props.onCancel} />
    </form>
  );
}

/**
 * DNS records: every record of the pod with whether DNS has it and its TTL, plus the pod's shared verification values.
 * A table while the panel is wide enough to read each value, else one card per record (container query). TXT records
 * made for host verification can be edited or removed here; the others link to the section that owns them (Point it,
 * Email, Nameservers). New TXT records come from the "What is it for?" picker, whose button sits in the panel head.
 * Removing a TXT record asks first (it is live in DNS); the dialog keeps a refused removal's message.
 */
export function RecordsSection(props: {
  pod: PatchPod;
  login: string;
  records: RecordItem[];
  shared: SharedTxtEntry[];
  ttlSeconds: number;
  /** Not pointed yet: a placeholder row for the record pointing creates. */
  unpointed: boolean;
  /** The host's own verification preset, where the picker starts. */
  initialPreset?: string;
}) {
  const { pod } = props;
  const delegated = pod.host === 'ns';
  const [editing, setEditing] = useState<{ entry: TxtItem; name: string; key: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState('');
  const removal = useRemoveConfirm<{ entry: TxtItem; name: string; value: string; key: string }>();
  const { notice, setNotice, save } = usePodSave(pod.name);
  const adder = useTxtAdder({ pod, login: props.login, label: 'Add TXT record', initial: props.initialPreset, noShared: false });
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (editing || !refocus.current) return;
    triggers.current.get(refocus.current)?.focus();
    refocus.current = null;
  }, [editing]);
  const ttl = `TTL ${ttlText(props.ttlSeconds)}`;

  const closeEdit = () => {
    refocus.current = editing?.key ?? null;
    setEditing(null);
  };
  const confirmRemove = async () => {
    const r = removal.item;
    if (!r) return;
    removal.setError('');
    const next = currentTxt(pod.txt).filter((t) => !sameEntry(t, r.entry));
    const checked = txtBody(pod, props.login, next);
    if (!checked.ok) return removal.setError(checked.error);
    setBusyKey(r.key);
    const err = await save(checked.body, 'Removed.');
    setBusyKey(null);
    if (err) return removal.setError(err);
    removal.done();
  };
  const editSave = async (txt: TxtItem[]): Promise<string | null> => {
    const checked = txtBody(pod, props.login, txt);
    if (!checked.ok) return checked.error;
    const err = await save(checked.body, 'Saved.');
    if (!err) closeEdit();
    return err;
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !editing) return;
    e.stopPropagation();
    closeEdit();
  };

  const actions = (row: RecordItem, key: string) => {
    const entry = txtEntryOf(pod, row);
    const label = `Actions for ${row.type} record ${row.name}`;
    if (entry && txtPreset(entry.preset)?.group === 'verify') {
      return (
        <RowActions label={label}>
          <span className={s.rowActions}>
            <button
              ref={(el) => {
                if (el) triggers.current.set(key, el);
                else triggers.current.delete(key);
              }}
              type="button"
              className={btn.link}
              aria-label={`Edit TXT ${row.name}: ${row.value}`}
              onClick={() => {
                setNotice('');
                setError('');
                setEditing({ entry, name: row.name, key });
              }}
            >
              Edit
            </button>
            <button
              type="button"
              className={btn.link}
              disabled={busyKey !== null}
              aria-label={`Remove TXT ${row.name}: ${row.value}`}
              onClick={(e) => {
                setError('');
                setNotice('');
                removal.ask({ entry, name: row.name, value: row.value, key }, e.currentTarget);
              }}
            >
              {busyKey === key ? 'Removing…' : 'Remove'}
            </button>
          </span>
        </RowActions>
      );
    }
    if (row.type === 'TXT' && !entry) return <span className={s.small}>Kept as it is</span>;
    const at = row.name === pod.name;
    const [href, word] =
      row.type === 'NS' ? ['#nameservers', 'Nameservers'] : row.type === 'MX' || row.type === 'TXT' || (row.type === 'CNAME' && !at) ? ['#email', 'Email'] : ['#point', 'Change'];
    return (
      <span className={s.rowActions}>
        <a href={href} className={btn.link} aria-label={`${word}: ${row.type} ${row.name}`}>
          {word}
        </a>
      </span>
    );
  };

  const empty = !props.unpointed && props.records.length === 0 && props.shared.length === 0;
  return (
    <PodPanel
      id="records"
      title="DNS records"
      intro="What Podu has written to DNS for this pod, and whether DNS has it yet."
      action={delegated ? undefined : adder.button}
      foot={
        <span className={`${s.small} ${s.footNote}`}>
          A, CNAME and TXT records are created right away; A and CNAME come from <a href="#point">Point it</a>. Email (MX) and nameservers (NS) need a
          request. Every record has a TTL of {ttlText(props.ttlSeconds)}.
        </span>
      }
    >
      <div className={s.stack} onKeyDown={onKey}>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <caption className="sr-only">DNS records of {pod.name}.podu.dev</caption>
            <thead>
              <tr>
                <th scope="col" className={s.colType}>
                  Type
                </th>
                <th scope="col" className={s.colName}>
                  Name
                </th>
                <th scope="col">Value and status</th>
                <th scope="col" className={s.colActions}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {props.unpointed && (
                <Row
                  type="CNAME"
                  name={pod.name}
                  value={<span className={s.valueNone}>Set when you point it</span>}
                  meta={<>Not created yet · {ttl}</>}
                  actions={
                    <span className={s.rowActions}>
                      <a href="#point" className={btn.link}>
                        Point it
                      </a>
                    </span>
                  }
                />
              )}
              {props.records.map((r, i) => {
                const key = `${r.type}/${r.name}/${r.value}/${i}`;
                return (
                  <Row
                    key={key}
                    type={r.type}
                    name={r.name}
                    value={<span className={s.value}>{r.value}</span>}
                    meta={
                      <>
                        <Sync kind={r.syncKind} text={r.syncText} />
                        <span>{ttl}</span>
                      </>
                    }
                    actions={actions(r, key)}
                  />
                );
              })}
              {props.shared.map((e) => (
                <Row
                  key={`shared-${e.id}`}
                  type="TXT"
                  name={e.name.replace(/\.podu\.dev$/, '')}
                  value={<span className={s.value}>{e.value}</span>}
                  meta={
                    <>
                      <Sync kind="shared" text={`Shared · removed ${claimedOn(e.expiresAt)}`} />
                      <span>{ttl}</span>
                    </>
                  }
                  actions={
                    <span className={s.rowActions}>
                      <a href="#verification" className={btn.link} aria-label={`Verification: TXT ${e.name}`}>
                        Verification
                      </a>
                    </span>
                  }
                />
              ))}
              {empty && (
                <tr>
                  <td colSpan={4} className={`${s.emptyTd} ${s.small}`}>
                    No records yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {editing && <TxtEdit pod={pod} login={props.login} entry={editing.entry} name={editing.name} onSave={editSave} onCancel={closeEdit} />}
        {error && (
          <p role="alert" className={field.error}>
            {error}
          </p>
        )}
        <p ref={removal.statusLine} role="status" aria-live="polite" className={s.statusLine} tabIndex={-1}>
          {notice}
        </p>
        {!delegated && adder.form}
        {!delegated && adder.status}
      </div>
      <ConfirmDialog
        open={removal.open}
        title={`Remove the TXT record ${removal.item?.name ?? ''}.podu.dev?`}
        confirmLabel="Remove record"
        destructive
        busy={busyKey !== null}
        error={removal.error}
        onConfirm={() => void confirmRemove()}
        onCancel={removal.cancel}
      >
        <span className={s.confirmText}>
          <span className={s.itemValue}>{removal.item?.value}</span>
          <span>It leaves DNS within a few minutes. A service that checks for it, such as a domain verification, stops finding it.</span>
        </span>
      </ConfirmDialog>
    </PodPanel>
  );
}
