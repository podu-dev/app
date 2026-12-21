'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import btn from '@/components/button.module.css';
import { Badge } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { Page, PageHead, pageCss } from '@/components/ui/page';
import { Addr } from '@/components/ui/rec-line';
import { dayText } from '@/lib/dates';
import { daysLeft, daysLeftText } from '@/lib/pods/lifecycle';
import { RESERVE_DAYS } from '@/lib/pods/constants';
import s from './claim.module.css';

type Props = { name: string; reservedUntil: string | null };

const dateText = (iso: string | null): string | null => (iso ? dayText(iso) || null : null);

/**
 * 201 → the pod is reserved for the user: it's theirs, the 14-day clock
 * with its date, and the next step. Focus moves to the heading so the result is read out.
 */
export function DonePanel({ name, reservedUntil }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const until = dateText(reservedUntil);
  const days = until ? daysLeft(reservedUntil, new Date()) : RESERVE_DAYS;

  return (
    <Page narrow>
      <PageHead
        titleRef={heading}
        titleId="claim-done-title"
        title={
          <>
            <Addr name={name} size="lg" /> is yours
          </>
        }
      />
      <div className={pageCss.panel}>
        <div className={pageCss.panelBody}>
          <Callout tone="ok" title="Claimed and reserved for you.">
            Nobody else can claim <span className={s.wrapAnywhere}>{name}</span> now. It shows in My Pods as <b>Reserved · not pointed yet</b> until you
            tell us where your project lives.
          </Callout>
          <Callout tone="warn" icon="calendar">
            <span className={s.deadline}>
              <Badge tone="warn">{daysLeftText(days)}</Badge>
              <span>
                Point it {until ? <>by <b>{until}</b> </> : `within ${RESERVE_DAYS} days `}to keep it. We&apos;ll email you when 7 days and 1 day are left.
                If it&apos;s still not pointed, the name is released and anyone can claim it.
              </span>
            </span>
          </Callout>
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
