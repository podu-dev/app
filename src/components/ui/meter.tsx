import s from './meter.module.css';

type Props = {
  value: number;
  max: number;
  /** What is measured: "Pods used". */
  label: string;
  /** The visible numbers; default "3 of 5". Also the spoken value. */
  text?: string;
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Used against a limit, e.g. pods used of the account's limit. role="meter" with the numbers and a
 * value text, so it reads "Pods used, 3 of 5". At or over the limit the bar turns the danger colour; the text says it too.
 */
export function Meter({ value, max, label, text }: Props) {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 1;
  const now = clamp(Number.isFinite(value) ? value : 0, 0, safeMax);
  const words = text ?? `${value} of ${max}`;
  const pct = Math.round((now / safeMax) * 100);
  return (
    <div className={now >= safeMax ? `${s.wrap} ${s.full}` : s.wrap}>
      <div
        className={s.track}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={safeMax}
        aria-valuenow={now}
        aria-valuetext={words}
      >
        <span className={s.fill} style={{ width: `${pct}%` }} />
      </div>
      <span className={s.text} aria-hidden="true">
        {words}
      </span>
    </div>
  );
}
