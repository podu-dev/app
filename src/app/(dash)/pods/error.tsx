'use client';

import { startTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ErrorState } from '@/components/ui/states';
import { Page } from '@/components/ui/page';

/**
 * My Pods failed to render (a database hiccup, say). The error itself is never shown: it may hold internal detail.
 * Try again refetches the server data and re-renders the segment.
 */
export default function PodsError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <Page>
      <ErrorState title="We couldn't load your pods" level={1} onRetry={retry}>
        Something went wrong on our side; your pods are not affected. Try again in a moment. If it keeps happening, email{' '}
        <a href="mailto:support@podu.dev">support@podu.dev</a>.
      </ErrorState>
    </Page>
  );
}
