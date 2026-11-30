import s from './badge.module.css';

export type BadgeTone = 'ok' | 'warn' | 'bad' | 'info' | 'outline' | 'neutral';

type Props = {
  tone?: BadgeTone;
  dot?: boolean;
  children: React.ReactNode;
  className?: string;
};

export function Badge({ tone = 'neutral', dot, children, className }: Props) {
  const cls = [s.badge, tone !== 'neutral' && s[tone], className].filter(Boolean).join(' ');
  return (
    <span className={cls} data-tone={tone}>
      {dot && <span className={s.dot} aria-hidden="true" />}
      {children}
    </span>
  );
}
