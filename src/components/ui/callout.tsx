import { Icon, type AnyIcon } from './icon';
import s from './callout.module.css';

export type CalloutTone = 'info' | 'warn' | 'bad' | 'ok';

const ICON: Record<CalloutTone, AnyIcon> = { info: 'info', warn: 'alert', bad: 'alert', ok: 'check' };

type Props = {
  tone?: CalloutTone;
  title?: React.ReactNode;
  children?: React.ReactNode;
  action?: React.ReactNode;
  icon?: AnyIcon;
  role?: 'status' | 'alert';
  className?: string;
};

export function Callout({ tone = 'info', title, children, action, icon, role, className }: Props) {
  return (
    <div className={[s.callout, tone !== 'info' && s[tone], className].filter(Boolean).join(' ')} role={role} data-tone={tone}>
      <span className={s.icon}>
        <Icon name={icon ?? ICON[tone]} small />
      </span>
      <div className={s.body}>
        {title && <span className={s.title}>{title}</span>}
        {title && children ? ' ' : null}
        {children}
      </div>
      {action && <div className={s.action}>{action}</div>}
    </div>
  );
}
