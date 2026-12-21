import { useId } from 'react';
import s from './setting-row.module.css';

type Props = {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** The control: a button, a toggle, a select. It can point at `ids` for its label and description. */
  children?: React.ReactNode | ((ids: { titleId: string; descriptionId: string | undefined }) => React.ReactNode);
  /** More under the description, in the same column (facts, a meter, a short list). */
  extra?: React.ReactNode;
  /** Heading level of the title inside its panel (default h3). */
  level?: 2 | 3 | 4;
};

/** One setting in a panel: title and description, then its control. Rows stack with a line between. */
export function SettingRow({ title, description, children, extra, level = 3 }: Props) {
  const id = useId();
  const titleId = `${id}-t`;
  const descriptionId = description ? `${id}-d` : undefined;
  const H = `h${level}` as 'h2' | 'h3' | 'h4';
  return (
    <div className={s.setting}>
      <div className={s.t}>
        <H id={titleId} className={s.title}>
          {title}
        </H>
        {description && (
          <p id={descriptionId} className={s.desc}>
            {description}
          </p>
        )}
        {extra}
      </div>
      {children !== undefined && <div className={s.control}>{typeof children === 'function' ? children({ titleId, descriptionId }) : children}</div>}
    </div>
  );
}
