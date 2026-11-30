import Link from 'next/link';
import { Wordmark } from './wordmark';
import s from './slim-header.module.css';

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
