import Link from 'next/link';
import type { Metadata } from 'next';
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

/**
 * My Pods: every pod with its health, search/filter/sort in the
 * URL, the pods used against the account's limit, the open requests, and the empty state.
 */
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
        actions={
          pods.length > 0 && (
            <>
              {availability.kind !== 'full' && (
                <span className={s.used}>
                  <b>{pods.length}</b> of {limit} {plural(limit)} used · always free
                </span>
              )}
              <ClaimAction availability={availability} label="Claim a pod" />
            </>
          )
        }
      >
        {personal ? (
          <p className={s.small}>
            Your account has a personal limit of {limit} {plural(limit)}.
          </p>
        ) : (
          isPrelaunch() && <p className={s.small}>{EARLY_ACCESS_NOTE}</p>
        )}
      </PageHead>

      {openRequests > 0 && (
        <p className={s.requestLine}>
          <span className={s.dot} style={{ color: 'var(--bridge)' }} aria-hidden="true" />
          <span>{openRequests === 1 ? 'You have 1 open request waiting for review.' : `You have ${openRequests} open requests waiting for review.`}</span>
          <Link href="/requests" className={s.calloutLink}>
            See requests
          </Link>
        </p>
      )}

      {pods.length === 0 ? (
        <EmptyState title="No pods yet" action={<ClaimAction availability={availability} label="Claim a pod" />}>
          Claim a name like <Addr name="you" /> and point it at your host. It&apos;s reserved for you at once; point it within {RESERVE_DAYS} days.
        </EmptyState>
      ) : (
        <PodList pods={pods.map((p) => toSummary(p, now))} initial={parseListQuery(params)} />
      )}

      <p className={s.small}>
        We email you when a pod stops reaching your site, and before an unused pod is released.
      </p>
    </Page>
  );
}
