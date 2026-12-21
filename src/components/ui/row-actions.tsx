import s from './row-actions.module.css';

/**
 * The buttons at the end of a row, grouped and named after the row ("Actions for
 * alice.podu.dev") so a screen reader knows which row they act on.
 */
export function RowActions({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={s.actions} role="group" aria-label={label}>
      {children}
    </div>
  );
}
