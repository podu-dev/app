import { Icon, type AnyIcon } from './icon';
import s from './icon-button.module.css';

type Props = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label' | 'title'> & {
  icon: AnyIcon;
  /** The accessible name, the full action ("Ban @alice"). */
  label: string;
  /** The short tooltip shown on hover and on keyboard focus ("Ban"); the label when not given. */
  tip?: string;
  tone?: 'default' | 'danger';
};

/**
 * A 44 px icon-only button with an accessible name and a tooltip that shows on hover and on keyboard focus (a CSS
 * tooltip, not `title`, which keyboard users never see). The tooltip opens to the left, so it stays inside a table's
 * scroll box when the button sits at the end of a row.
 */
export function IconButton({ icon, label, tip, tone = 'default', className, type = 'button', ...rest }: Props) {
  return (
    <button {...rest} type={type} aria-label={label} data-tooltip={tip ?? label} className={[s.btn, tone === 'danger' && s.danger, className].filter(Boolean).join(' ')}>
      <Icon name={icon} />
    </button>
  );
}
