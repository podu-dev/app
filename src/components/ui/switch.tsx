'use client';

import s from './switch.module.css';

type Props = {
  checked: boolean;
  onChange?: (next: boolean) => void;
  /** The setting's visible title, by id (the switch is named by it). */
  labelledBy: string;
  describedBy?: string;
  disabled?: boolean;
  busy?: boolean;
};

/**
 * An on/off setting (role="switch"): named by the setting's title, announced as on or off. A 44 px target around a
 * small track; the words "On"/"Off" sit next to it, so colour is never the only cue. Disabled switches show a setting
 * that can't be changed.
 */
export function Switch({ checked, onChange, labelledBy, describedBy, disabled, busy }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-busy={busy || undefined}
      // Busy is not disabled: disabling the focused button would drop keyboard focus to the page. Presses wait instead.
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
