'use client';

import { startTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ErrorState } from '@/components/ui/states';
import s from './ops.module.css';

/**
 * An admin page failed to render (the database is down, say). The error itself is never shown: it may hold internal
 * detail. The words don't name the admin area either. Try again refetches the server data and re-renders.
 */
export default function AdminError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <div className={s.page}>
      <ErrorState title="This page didn't load" level={1} onRetry={retry}>
        Something went wrong on our side. Nothing was changed. Try again in a moment.
      </ErrorState>
    </div>
  );
}
