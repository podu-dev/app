import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { accountStatus } from '@/lib/account/delete';
import { isAdminUser } from '@/lib/admin/guard';
import { requireUser } from '@/lib/auth/require';
import { getDeps } from '@/lib/deps';
import { isPrelaunch } from '@/lib/launch';
import { dashOrigin, publicOrigin } from '@/lib/origins';
import { getMyPodDetail } from '@/lib/pods/detail';
import { requestAvailability } from '@/lib/requests/availability';
import { PodDetailView } from './_components/pod-detail';

export const metadata: Metadata = { title: 'Your pod', robots: { index: false, follow: false } };

const POD_NAME = /^[a-z0-9-]{1,63}$/;

type Props = { params: Promise<{ name: string }> };

export default async function PodPage({ params }: Props) {
  const { name: raw } = await params;
  const user = await requireUser(`/pods/${encodeURIComponent(raw)}`);
  const name = raw.toLowerCase();
  if (!POD_NAME.test(name)) notFound();
  if (name !== raw) permanentRedirect(`/pods/${name}`);
  const deps = getDeps();
  const detail = await getMyPodDetail(deps, user, name);
  if (!detail) notFound();
  const now = (deps.now ?? (() => new Date()))();
  const [admin, status] = await Promise.all([isAdminUser(deps, user), accountStatus(deps, user.id)]);
  const who = { prelaunch: isPrelaunch(), admin, banned: status?.banned ?? false };
  const availability = { mx: requestAvailability({ type: 'mx', ...who }), ns: requestAvailability({ type: 'ns', ...who }) };
  return <PodDetailView detail={detail} login={detail.githubLogin} now={now} siteUrl={publicOrigin()} availability={availability} dashHost={new URL(dashOrigin()).host} />;
}
