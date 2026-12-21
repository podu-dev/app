'use client';

import { startTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ErrorState } from '@/components/ui/states';
import { Page } from '@/components/ui/page';

/**
 * The claim page failed to render (its code failed to load, say). A claim may already have gone through, so point to
 * My Pods. The error itself is never shown: it may hold internal detail. Try again refetches and re-renders.
 */
export default function ClaimError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <Page>
      <ErrorState title="Something went wrong on this page." level={1} onRetry={retry}>
        If you just claimed a name, check <Link href="/pods">My Pods</Link>.
      </ErrorState>
    </Page>
  );
}
