import { Icon, type AnyIcon } from './icon';
import s from './icon-button.module.css';

type Props = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label' | 'title'> & {
  icon: AnyIcon;
  label: string;
  tip?: string;
  tone?: 'default' | 'danger';
};

export function IconButton({ icon, label, tip, tone = 'default', className, type = 'button', ...rest }: Props) {
  return (
    <button {...rest} type={type} aria-label={label} data-tooltip={tip ?? label} className={[s.btn, tone === 'danger' && s.danger, className].filter(Boolean).join(' ')}>
      <Icon name={icon} />
    </button>
  );
}
