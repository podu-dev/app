import Link from 'next/link';
import { Wordmark } from './wordmark';
import s from './slim-header.module.css';

/**
 * The slim header: the wordmark, linking to / (My Pods when signed in,
 * sign-in otherwise), and an optional action on the right ("Sign in" on the report form). Never a link to www.
 * Signed-in pages get the full chrome instead (src/components/dash/).
 */
export function SlimHeader({ action }: { action?: React.ReactNode }) {
  return (
    <header className={s.header}>
      <Link href="/" aria-label="Podu" className={s.logo}>
        <Wordmark tone="ink" width={76} />
      </Link>
      {action}
    </header>
  );
}
