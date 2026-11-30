import btn from '@/components/button.module.css';
import { Icon, type AnyIcon } from './icon';
import s from './states.module.css';

type EmptyProps = {
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  icon?: AnyIcon;
  level?: 1 | 2 | 3;
};

export function EmptyState({ title, children, action, icon = 'pods', level = 2 }: EmptyProps) {
  const H = `h${level}` as 'h1' | 'h2' | 'h3';
  return (
    <div className={`${s.panel} ${s.empty}`}>
      <span className={s.ring}>
        <Icon name={icon} />
      </span>
      <H className={s.title}>{title}</H>
      {children && <p className={s.text}>{children}</p>}
      {action && <div className={s.actions}>{action}</div>}
    </div>
  );
}

export function Skeleton({ width = '100%' }: { width?: string }) {
  return <span className={s.skel} style={{ width }} aria-hidden="true" />;
}

export function LoadingState({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div className={`${s.panel} ${s.loading}`} aria-busy="true">
      <p role="status" className="sr-only">
        {label}
      </p>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={s.loadRow} aria-hidden="true">
          <Skeleton width="70%" />
          <Skeleton width="60%" />
          <Skeleton width="50%" />
        </div>
      ))}
    </div>
  );
}

type ErrorProps = {
  title: string;
  children?: React.ReactNode;
  onRetry?: () => void;
  retryHref?: string;
  retryLabel?: string;
  level?: 1 | 2 | 3;
};

export function ErrorState({ title, children, onRetry, retryHref, retryLabel = 'Try again', level = 2 }: ErrorProps) {
  const H = `h${level}` as 'h1' | 'h2' | 'h3';
  return (
    <div className={`${s.panel} ${s.empty} ${s.bad}`} role="alert">
      <span className={s.ring}>
        <Icon name="alert" />
      </span>
      <H className={s.title}>{title}</H>
      {children && <p className={s.text}>{children}</p>}
      {(onRetry || retryHref) && (
        <div className={s.actions}>
          {onRetry ? (
            <RetryButton onRetry={onRetry} label={retryLabel} />
          ) : (
            <a href={retryHref} className={retryClass}>
              <Icon name="refresh" small />
              {retryLabel}
            </a>
          )}
        </div>
      )}
    </div>
  );
}

const retryClass = `${btn.secondary} ${btn.sm}`;

function RetryButton({ onRetry, label }: { onRetry: () => void; label: string }) {
  return (
    <button type="button" className={retryClass} onClick={onRetry}>
      <Icon name="refresh" small />
      {label}
    </button>
  );
}
