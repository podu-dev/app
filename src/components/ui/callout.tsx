import { Icon, type AnyIcon } from './icon';
import s from './callout.module.css';

export type CalloutTone = 'info' | 'warn' | 'bad' | 'ok';

const ICON: Record<CalloutTone, AnyIcon> = { info: 'info', warn: 'alert', bad: 'alert', ok: 'check' };

type Props = {
  tone?: CalloutTone;
  /** A bold first sentence. */
  title?: React.ReactNode;
  children?: React.ReactNode;
  /** A link or button on the right ("See requests"). */
  action?: React.ReactNode;
  icon?: AnyIcon;
  /**
   * Announce it: "status" for a result that appears after an action, "alert" for an error. Leave unset for a callout
   * that is part of the page from the start.
   */
  role?: 'status' | 'alert';
  className?: string;
};

/** A boxed note in the page: info, warn, bad or ok. The words carry the meaning, not the colour. */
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
