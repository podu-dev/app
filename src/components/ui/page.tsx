import type { Ref } from 'react';
import s from './page.module.css';

/** Class names for page parts that are plain elements (panels, sections, steps, the small text style). */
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

/**
 * A page body: up to 1440 px wide, or 800 px with `narrow`; `centred` for the signed-out pages,
 * which have no sidebar beside them.
 */
export function Page({ children, narrow, centred, className }: { children: React.ReactNode; narrow?: boolean; centred?: boolean; className?: string }) {
  const cls = [s.page, narrow && s.narrow, centred && s.centred, className].filter(Boolean).join(' ');
  return <div className={cls}>{children}</div>;
}

type HeadProps = {
  title: React.ReactNode;
  sub?: React.ReactNode;
  /** Buttons or links on the right (they wrap below the title on narrow screens). */
  actions?: React.ReactNode;
  /** Extra content under the sub line (a meter). */
  children?: React.ReactNode;
  titleId?: string;
  /** For pages that move focus to the heading after an action (claim success). Makes the heading focusable. */
  titleRef?: Ref<HTMLHeadingElement>;
};

/** The page heading row: the one h1, a muted line under it, actions on the right. */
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

/** Main column and a side column: the side drops below the main one under 820 px. */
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
