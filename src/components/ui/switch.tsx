'use client';

import s from './switch.module.css';

type Props = {
  checked: boolean;
  onChange?: (next: boolean) => void;
  labelledBy: string;
  describedBy?: string;
  disabled?: boolean;
  busy?: boolean;
};

export function Switch({ checked, onChange, labelledBy, describedBy, disabled, busy }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-busy={busy || undefined}
      disabled={disabled}
      className={s.switch}
      onClick={() => {
        if (!busy) onChange?.(!checked);
      }}
    >
      <span className={s.track} aria-hidden="true">
        <span className={s.thumb} />
      </span>
      <span className={s.word} aria-hidden="true">
        {checked ? 'On' : 'Off'}
      </span>
    </button>
  );
}
