import type { Ref } from 'react';
import s from './page.module.css';

export const pageCss = {
  panel: s.panel,
  panelBody: s.panelBody,
  panelFoot: s.panelFoot,
  panelFootQuiet: `${s.panelFoot} ${s.panelFootQuiet}`,
  section: s.section,
  sectionTitle: s.sectionTitle,
  rule: s.rule,
  small: s.small,
  actions: s.actions,
  steps: s.steps,
};

export function Page({ children, narrow, centred, className }: { children: React.ReactNode; narrow?: boolean; centred?: boolean; className?: string }) {
  const cls = [s.page, narrow && s.narrow, centred && s.centred, className].filter(Boolean).join(' ');
  return <div className={cls}>{children}</div>;
}

type HeadProps = {
  title: React.ReactNode;
  sub?: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  titleId?: string;
  titleRef?: Ref<HTMLHeadingElement>;
};

export function PageHead({ title, sub, actions, children, titleId, titleRef }: HeadProps) {
  return (
    <div className={s.head}>
      <div className={s.headText}>
        <h1 id={titleId} ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={s.title}>
          {title}
        </h1>
        {sub && <p className={s.sub}>{sub}</p>}
        {children}
      </div>
      {actions && <div className={s.headActions}>{actions}</div>}
    </div>
  );
}

export function Split({ children, aside, asideLabel }: { children: React.ReactNode; aside: React.ReactNode; asideLabel: string }) {
  return (
    <div className={s.split}>
      <div className={s.grow}>{children}</div>
      <aside className={s.aside} aria-label={asideLabel}>
        {aside}
      </aside>
    </div>
  );
}
