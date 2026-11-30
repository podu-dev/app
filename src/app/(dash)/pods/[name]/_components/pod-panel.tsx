import { pageCss } from '@/components/ui/page';
import s from './pod.module.css';

type Props = {
  id: string;
  title: string;
  intro?: React.ReactNode;
  action?: React.ReactNode;
  foot?: React.ReactNode;
  strong?: boolean;
  raw?: boolean;
  children: React.ReactNode;
};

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
