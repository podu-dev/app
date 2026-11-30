import Link from 'next/link';
import type { Metadata } from 'next';
import { Callout } from '@/components/ui/callout';
import { Meter } from '@/components/ui/meter';
import { Page, PageHead } from '@/components/ui/page';
import { Addr } from '@/components/ui/rec-line';
import { EmptyState } from '@/components/ui/states';
import { pathWithQuery, requireUser, type SearchParams } from '@/lib/auth/require';
import { countsOrNull, userChromeCounts } from '@/lib/dash/counts';
import { getDeps } from '@/lib/deps';
import { EARLY_ACCESS_NOTE, isPrelaunch } from '@/lib/launch';
import { claimAvailability } from '@/lib/pods/claim-availability';
import { RESERVE_DAYS } from '@/lib/pods/constants';
import { listMyPods } from '@/lib/pods/queries';
import { podLimitInfo } from '@/lib/pods/service';
import { pageMetadata } from '@/lib/seo';
import { ClaimAction } from '../claim-action';
import { parseListQuery } from '../list-state';
import { PodList } from '../pod-list';
import { toSummary } from '../pod-summary';
import s from '../my-pods.module.css';

export const metadata: Metadata = {
  ...pageMetadata({ path: '/pods', title: 'My Pods', description: 'Your pods on podu.dev: status, where they point, and what to do next.' }),
  robots: { index: false, follow: false },
};

const plural = (n: number) => (n === 1 ? 'pod' : 'pods');

type Props = { searchParams: Promise<SearchParams> };

export default async function PodsPage({ searchParams }: Props) {
  const params = await searchParams;
  const user = await requireUser(pathWithQuery('/pods', params));
  const deps = getDeps();
  const now = (deps.now ?? (() => new Date()))();
  const [pods, { limit, personal }, counts] = await Promise.all([
    listMyPods(deps, user),
    podLimitInfo(deps, user.id),
    countsOrNull('My Pods', () => userChromeCounts(deps.db, user.id)),
  ]);
  const availability = claimAvailability({ used: pods.length, limit });
  const openRequests = counts?.openRequests ?? 0;

  return (
    <Page>
      <PageHead
        title="My Pods"
        sub={`A pod you claim but don't point is released after ${RESERVE_DAYS} days.`}
        actions={pods.length > 0 && <ClaimAction availability={availability} label="Claim a pod" />}
      >
        <div className={s.meter}>
          <Meter value={pods.length} max={limit} label="Pods used" text={`${pods.length} of ${limit} ${plural(limit)}`} />
        </div>
        {personal ? (
          <p className={s.small}>
            Your account has a personal limit of {limit} {plural(limit)}.
          </p>
        ) : (
          isPrelaunch() && <p className={s.small}>{EARLY_ACCESS_NOTE}</p>
        )}
      </PageHead>

      {openRequests > 0 && (
        <Callout
          icon="inbox"
          action={
            <Link href="/requests" className={s.calloutLink}>
              See requests
            </Link>
          }
        >
          {openRequests === 1 ? '1 open request, waiting for review.' : `${openRequests} open requests, waiting for review.`}
        </Callout>
      )}

      {pods.length === 0 ? (
        <EmptyState title="No pods yet" action={<ClaimAction availability={availability} label="Claim a pod" />}>
          Claim a name like <Addr name="you" /> and point it at your host. It&apos;s reserved for you at once; point it within {RESERVE_DAYS} days.
        </EmptyState>
      ) : (
        <PodList pods={pods.map((p) => toSummary(p, now))} initial={parseListQuery(params)} />
      )}

      <p className={s.small}>
        We email the address on your account when a pod stops reaching your site, and before an unused pod is released.
      </p>
    </Page>
  );
}
