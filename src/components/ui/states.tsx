import btn from '@/components/button.module.css';
import { Icon, type AnyIcon } from './icon';
import s from './states.module.css';

type EmptyProps = {
  title: string;
  children?: React.ReactNode;
  /** The next step: usually one primary button or link. */
  action?: React.ReactNode;
  icon?: AnyIcon;
  /** Heading level inside the page (default h2; h1 when the state is the whole page). */
  level?: 1 | 2 | 3;
};

/** Nothing here yet: an icon in a ring, a heading, a line, one action. */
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

/** One grey bar standing in for text while it loads. Decorative. */
export function Skeleton({ width = '100%' }: { width?: string }) {
  return <span className={s.skel} style={{ width }} aria-hidden="true" />;
}

/**
 * Loading rows that keep the final height, announced once as a status with
 * `label` ("Loading your pods"). The bars are hidden from screen readers.
 */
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
  /** Try again: a handler (client) or a link (reload the page). */
  onRetry?: () => void;
  retryHref?: string;
  retryLabel?: string;
  level?: 1 | 2 | 3;
};

/**
 * Something failed to load. role="alert" so it is announced; never shows the raw error (it may hold internal detail).
 * The retry is a real button or link.
 */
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
