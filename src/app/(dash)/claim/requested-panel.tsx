'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import btn from '@/components/button.module.css';
import { Callout } from '@/components/ui/callout';
import { Page, PageHead, pageCss } from '@/components/ui/page';
import { Addr } from '@/components/ui/rec-line';
import { RESERVE_DAYS } from '@/lib/pods/constants';

/** After a name request was stored (201). Nothing is reserved yet: a person decides, then we email the requester. */
export function RequestedPanel({ name, onAgain }: { name: string; onAgain: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <Page narrow>
      <PageHead titleRef={heading}
        titleId="claim-requested-title" title="Request sent. We'll email you when it's decided." />
      <div className={pageCss.panel}>
        <div className={pageCss.panelBody}>
          <Callout tone="info" icon="inbox">
            You asked for <Addr name={name} />. A person reads every request. If it&apos;s approved, the pod is reserved for you with a fresh{' '}
            {RESERVE_DAYS} days to point it, and shows up in My Pods.
          </Callout>
          <div className={pageCss.actions}>
            <Link href="/requests" className={btn.primary}>
              See my requests
            </Link>
            <Link href="/pods" className={btn.secondary}>
              Go to My Pods
            </Link>
            <button type="button" className={btn.ghost} onClick={onAgain}>
              Claim another pod
            </button>
          </div>
        </div>
      </div>
    </Page>
  );
}
