import { pageCss } from '@/components/ui/page';
import s from './pod.module.css';

type Props = {
  /** The section id: deep links (/pods/<name>#records) and the jump list use it. */
  id: string;
  title: string;
  /** One muted line under the title. */
  intro?: React.ReactNode;
  /** A button on the right of the head ("Add TXT record"). */
  action?: React.ReactNode;
  /** A note or buttons under the body (design .panel-foot). */
  foot?: React.ReactNode;
  /** Ink border: the panel that asks for the next step (Point it on a reserved pod). */
  strong?: boolean;
  /** The children bring their own body and foot (a form that spans both): use PanelBody / PanelFoot. */
  raw?: boolean;
  children: React.ReactNode;
};

/** One section of the pod page as a panel: an h2, a body, maybe a foot. */
export function PodPanel({ id, title, intro, action, foot, strong, raw, children }: Props) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={[pageCss.panel, s.panel, strong && s.strong].filter(Boolean).join(' ')}>
      <div className={s.panelHead}>
        <div className={s.panelTitle}>
          <h2 id={`${id}-title`} className={s.h2}>
            {title}
          </h2>
          {intro && <p className={s.small}>{intro}</p>}
        </div>
        {action}
      </div>
      {raw ? children : <PanelBody>{children}</PanelBody>}
      {foot && <PanelFoot>{foot}</PanelFoot>}
    </section>
  );
}

export const PanelBody = ({ children }: { children: React.ReactNode }) => <div className={pageCss.panelBody}>{children}</div>;
export const PanelFoot = ({ children }: { children: React.ReactNode }) => <div className={pageCss.panelFootQuiet}>{children}</div>;
