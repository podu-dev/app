'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import btn from '@/components/button.module.css';
import { Page, PageHead, pageCss } from '@/components/ui/page';
import { RESERVE_DAYS } from '@/lib/pods/constants';
import s from './claim.module.css';

/*
 * Stand-ins for DonePanel and RequestedPanel when their chunk fails to load after a successful send (a network drop,
 * or a new deploy since the page loaded). They live in the claim form's own chunk, so the outcome is always shown and
 * Next's "Application error" never is. next/link is in the shared app chunk.
 */

function useFocusOnMount() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return heading;
}

/** The pod is claimed: say so, and how to point it. Same heading id and focus as DonePanel. */
export function DoneFallback({ name }: { name: string }) {
  const heading = useFocusOnMount();
  return (
    <Page narrow>
      <PageHead titleRef={heading} titleId="claim-done-title" title={<span className={s.wrapAnywhere}>{`${name}.podu.dev is yours`}</span>} />
      <div className={pageCss.panel}>
        <div className={pageCss.panelBody}>
          <p>Point it within {RESERVE_DAYS} days. Open it from My Pods.</p>
          <div className={pageCss.actions}>
            <Link href={`/pods/${name}`} className={btn.primary}>
              Point it now
            </Link>
            <Link href="/pods" className={btn.ghost}>
              Go to My Pods
            </Link>
          </div>
        </div>
      </div>
    </Page>
  );
}

/** The name request is stored: say so, with the way to the requests. Same heading id and focus as RequestedPanel. */
export function RequestedFallback() {
  const heading = useFocusOnMount();
  return (
    <Page narrow>
      <PageHead titleRef={heading} titleId="claim-requested-title" title="Request sent" />
      <div className={pageCss.panel}>
        <div className={pageCss.panelBody}>
          <div className={pageCss.actions}>
            <Link href="/requests" className={btn.primary}>
              See my requests
            </Link>
          </div>
        </div>
      </div>
    </Page>
  );
}
