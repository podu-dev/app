import { pathWithQuery, requireUser, type SearchParams } from '@/lib/auth/require';
import { isAdminUser } from '@/lib/admin/guard';
import { getDeps } from '@/lib/deps';
import { EARLY_ACCESS_NOTE, isPrelaunch } from '@/lib/launch';
import { publicOrigin } from '@/lib/origins';
import { claimAvailability } from '@/lib/pods/claim-availability';
import { requestAvailability } from '@/lib/requests/availability';
import { listMyPods } from '@/lib/pods/queries';
import { podLimitInfo } from '@/lib/pods/service';
import { pageMetadata } from '@/lib/seo';
import { ClaimAside } from './claim-aside';
import { ClaimForm } from './claim-form';
import '@/components/recaptcha-badge.css';

export const metadata = pageMetadata({
  path: '/claim',
  title: 'Claim a pod',
  description: 'Pick a name and it is reserved for you at once. Point it at your host within 14 days.',
});

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

type Props = { searchParams: Promise<SearchParams> };

/**
 * Claim a pod. `?name=` prefills the name (www "Claim it" → /claim?name= → sign-in → back here with it filled in);
 * the form normalises it and never echoes anything else from the URL.
 */
export default async function ClaimPage({ searchParams }: Props) {
  const params = await searchParams;
  const user = await requireUser(pathWithQuery('/claim', params));
  const deps = getDeps();
  const [pods, { limit, personal }] = await Promise.all([listMyPods(deps, user), podLimitInfo(deps, user.id)]);
  const prelaunch = isPrelaunch();
  const admin = await isAdminUser(deps, user);
  // A banned account is refused by the request API itself; here only the early-access gate matters.
  const nameRequest = requestAvailability({ type: 'name', prelaunch, admin, banned: false });
  const siteUrl = publicOrigin();
  return (
    <ClaimForm
      initialName={(first(params.name) ?? '').slice(0, 100)}
      availability={claimAvailability({ used: pods.length, limit })}
      nameRequestClosed={nameRequest.kind === 'open' ? null : nameRequest.reason}
      earlyAccessNote={prelaunch && !personal ? EARLY_ACCESS_NOTE : null}
      podsLeft={limit - pods.length}
      limit={limit}
      siteUrl={siteUrl}
      aside={<ClaimAside limit={limit} siteUrl={siteUrl} />}
    />
  );
}
