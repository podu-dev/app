import s from './badge.module.css';

export type BadgeTone = 'ok' | 'warn' | 'bad' | 'info' | 'outline' | 'neutral';

type Props = {
  tone?: BadgeTone;
  /** A leading dot in the tone's colour (decorative: the word carries the meaning). */
  dot?: boolean;
  children: React.ReactNode;
  className?: string;
};

/** A short status word on a tinted pill. Text contrast is at least 4.5:1 in both themes. */
export function Badge({ tone = 'neutral', dot, children, className }: Props) {
  const cls = [s.badge, tone !== 'neutral' && s[tone], className].filter(Boolean).join(' ');
  return (
    <span className={cls} data-tone={tone}>
      {dot && <span className={s.dot} aria-hidden="true" />}
      {children}
    </span>
  );
}
