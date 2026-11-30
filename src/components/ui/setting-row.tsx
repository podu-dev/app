import { useId } from 'react';
import s from './setting-row.module.css';

type Props = {
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode | ((ids: { titleId: string; descriptionId: string | undefined }) => React.ReactNode);
  extra?: React.ReactNode;
  level?: 2 | 3 | 4;
};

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
