import { Icon } from './icon';
import s from './toolbar.module.css';

export function Toolbar({ children, label, className }: { children: React.ReactNode; label?: string; className?: string }) {
  return (
    <div className={className ? `${s.toolbar} ${className}` : s.toolbar} role={label ? 'group' : undefined} aria-label={label}>
      {children}
    </div>
  );
}

type SearchProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'className'> & {
  label: string;
};

export function SearchField({ label, placeholder, ...input }: SearchProps) {
  return (
    <label className={s.search}>
      <span className="sr-only">{label}</span>
      <span className={s.searchIcon}>
        <Icon name="search" small />
      </span>
      <input {...input} type="search" className={s.input} placeholder={placeholder ?? label} />
    </label>
  );
}

type SelectProps = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'className'> & {
  label: string;
  options: readonly { value: string; label: string }[];
};

export function SelectField({ label, options, ...select }: SelectProps) {
  return (
    <label className={s.select}>
      <span className="sr-only">{label}</span>
      <select {...select} className={s.selectEl}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
