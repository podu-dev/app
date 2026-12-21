'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import btn from '@/components/button.module.css';
import { Icon } from '@/components/ui/icon';
import type { PatchPod } from './pod-patch';
import { TxtForm, txtChoices } from './txt-form';
import { usePodSave } from './use-pod-save';
import s from './pod.module.css';

type Props = { pod: PatchPod; login: string; label: string; initial?: string; noShared?: boolean };

/**
 * The TXT picker (TxtForm) behind a button, split in parts so a section can put the button in its head and the form in
 * its body. Escape or Cancel closes the form and returns focus to the button; the result goes to a status line. No
 * button at all when the pod can hold no TXT record.
 */
export function useTxtAdder({ pod, login, label, initial, noShared }: Props) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const { notice, setNotice, save, addShared } = usePodSave(pod.name);
  // The button is back on screen once the form closes: focus returns to it then.
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    button.current?.focus();
  }, [open]);
  const available = txtChoices(pod, noShared).length > 0;
  const close = () => {
    refocus.current = true;
    setOpen(false);
  };
  const done = async (r: Promise<string | null>) => {
    const err = await r;
    if (!err) close();
    return err;
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  return {
    button:
      available && !open ? (
        <button
          ref={button}
          type="button"
          className={`${btn.secondary} ${btn.sm}`}
          aria-expanded={false}
          onClick={() => {
            setNotice('');
            setOpen(true);
          }}
        >
          <Icon name="plus" small />
          {label}
        </button>
      ) : null,
    form:
      available && open ? (
        <div onKeyDown={onKey}>
          <TxtForm
            pod={pod}
            login={login}
            initial={initial}
            noShared={noShared}
            onSave={(body) => done(save(body, 'Added.'))}
            onShared={(v) => done(addShared(v))}
            onCancel={close}
          />
        </div>
      ) : null,
    status: (
      <p role="status" aria-live="polite" className={s.statusLine}>
        {notice}
      </p>
    ),
  };
}

/** The picker in one place: the button, then the form where it was, then the result. */
export function TxtAdder(props: Props) {
  const { button, form, status } = useTxtAdder(props);
  if (!button && !form) return status;
  return (
    <div className={s.stack}>
      {button && <div className={s.row}>{button}</div>}
      {form}
      {status}
    </div>
  );
}
