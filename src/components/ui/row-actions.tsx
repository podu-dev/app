import s from './row-actions.module.css';

export function RowActions({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={s.actions} role="group" aria-label={label}>
      {children}
    </div>
  );
}
