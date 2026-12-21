import type { Metadata } from 'next';
import Link from 'next/link';
import { Callout } from '@/components/ui/callout';
import { Page, PageHead, Split, pageCss } from '@/components/ui/page';
import { Tabs } from '@/components/ui/tabs';
import { accountProfile } from '@/lib/account/profile';
import { pathWithQuery, requireUser, type SearchParams } from '@/lib/auth/require';
import { isAdminUser } from '@/lib/admin/guard';
import { getDeps } from '@/lib/deps';
import { isPrelaunch } from '@/lib/launch';
import { publicOrigin } from '@/lib/origins';
import { listMyPods, type MyPod } from '@/lib/pods/queries';
import { requestAvailability } from '@/lib/requests/availability';
import { MAX_OPEN_NAME_REQUESTS } from '@/lib/requests/constants';
import { RESERVE_DAYS } from '@/lib/pods/constants';
import { onARecords } from '@/lib/requests/mx-rules';
import { KIND_LABEL, type RequestKind } from '../request-rows';
import { MxRequestForm } from './mx-form';
import { NameRequestForm } from './name-form';
import { NsRequestForm } from './ns-form';
import s from './new-request.module.css';
import '@/components/recaptcha-badge.css';

export const metadata: Metadata = { title: 'New request', robots: { index: false, follow: false } };

const KINDS: readonly RequestKind[] = ['mx', 'ns', 'name'];
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** A pod that can take a request: not taken down, not being released. */
const open = (p: MyPod) => p.status !== 'suspended' && p.status !== 'deleting';

function Aside({ kind, siteUrl }: { kind: RequestKind; siteUrl: string }) {
  const steps =
    kind === 'mx'
      ? ['We check it by hand, usually within a day.', 'You get an email with the decision.', 'Once approved, add SPF, DMARC and DKIM yourself on the pod page.']
      : kind === 'ns'
        ? ['We check it by hand, usually within a day.', 'You get an email with the decision.', 'Once approved, your DNS provider answers for the whole pod.']
        : [
            'We check it by hand, usually within a day.',
            'You get an email with the decision.',
            `Once approved, the pod is reserved for you. Point it within ${RESERVE_DAYS} days, like any claim.`,
          ];
  return (
    <>
      <section className={pageCss.section} aria-labelledby="rn-next">
        <h2 id="rn-next" className={pageCss.sectionTitle}>
          What happens next
        </h2>
        <ol className={pageCss.steps}>
          {steps.map((t) => (
            <li key={t}>
              <span>{t}</span>
            </li>
          ))}
        </ol>
      </section>
      <hr className={pageCss.rule} />
      {kind === 'name' ? (
        <section className={pageCss.section} aria-labelledby="rn-more">
          <h2 id="rn-more" className={pageCss.sectionTitle}>
            Good to know
          </h2>
          <p className={pageCss.small}>You can have up to {MAX_OPEN_NAME_REQUESTS} name requests open at once. You need a free pod in your limit to ask, and an approved name counts as one of your pods.</p>
          <a href={`${siteUrl}/rules`} className={s.linkOut}>
            Name rules<span aria-hidden="true"> ↗</span>
          </a>
        </section>
      ) : (
        <section className={pageCss.section} aria-labelledby="rn-more">
          <h2 id="rn-more" className={pageCss.sectionTitle}>
            {kind === 'mx' ? 'Provider guides' : 'Before you ask'}
          </h2>
          <p className={pageCss.small}>
            {kind === 'mx'
              ? 'Microsoft 365, Google Workspace and Zoho, step by step.'
              : 'Set up the zone for your pod at your DNS provider first, so its nameservers already answer.'}
          </p>
          <a href={`${siteUrl}/guides`} className={s.linkOut}>
            Host guides<span aria-hidden="true"> ↗</span>
          </a>
        </section>
      )}
    </>
  );
}

/**
 * New request: pick the kind (Email (MX), Nameservers (NS), Reserved name) in tabs kept
 * in the URL (?kind=), then its form. ?pod= preselects a pod, ?name= fills the name. During early access every form
 * shows with sending disabled and its launch date (admins can test them). Signed in only.
 */
export default async function NewRequestPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const user = await requireUser(pathWithQuery('/requests/new', params));
  const deps = getDeps();
  const [pods, profile] = await Promise.all([listMyPods(deps, user), accountProfile(deps, user.id)]);
  const raw = first(params.kind);
  const kind: RequestKind = (KINDS as readonly string[]).includes(raw ?? '') ? (raw as RequestKind) : 'mx';
  const admin = await isAdminUser(deps, user);
  const prelaunch = isPrelaunch();
  const banned = profile?.banned ?? false;
  const availability = requestAvailability({ type: kind, prelaunch, admin, banned });
  // An admin testing a form that is still closed to everyone else (NS and name requests during early access).
  const adminTest = availability.kind === 'open' && requestAvailability({ type: kind, prelaunch, admin: false, banned }).kind === 'prelaunch';
  const initialPod = (first(params.pod) ?? '').slice(0, 63);
  const siteUrl = publicOrigin();
  const mxPods = pods.filter((p) => open(p) && onARecords(p)).map((p) => p.name);
  const nsPods = pods.filter(open).map((p) => p.name);
  // Switching kind keeps the chosen pod (?pod=), so "Ask for email" then "Nameservers" stays on that pod.
  const tabs = KINDS.map((k) => ({ key: k, label: KIND_LABEL[k], href: `/requests/new?${new URLSearchParams(initialPod ? { kind: k, pod: initialPod } : { kind: k })}` }));

  const noPods = (list: string[], text: React.ReactNode) =>
    list.length === 0 ? (
      <Callout
        tone="info"
        action={
          <Link href="/pods" className={s.linkOut}>
            Go to My Pods
          </Link>
        }
      >
        {text}
      </Callout>
    ) : null;

  return (
    <Page>
      <PageHead title="New request" sub="Email (MX), your own nameservers (NS) and reserved names are checked by hand first, usually within a day." />
      <Tabs label="Request type" items={tabs} current={kind} />
      <Split asideLabel="About this request" aside={<Aside kind={kind} siteUrl={siteUrl} />}>
        {kind === 'mx' &&
          (noPods(mxPods, "Email needs a pod on your own server (A records). Point a pod at your server's IPv4 address first, then ask.") ?? (
            <MxRequestForm pods={mxPods} initialPod={initialPod} availability={availability} adminTest={adminTest} />
          ))}
        {kind === 'ns' &&
          (noPods(nsPods, 'Nameservers are for a pod you already have. Claim a pod first, then ask.') ?? (
            <NsRequestForm pods={nsPods} initialPod={initialPod} availability={availability} adminTest={adminTest} />
          ))}
        {kind === 'name' && <NameRequestForm initialName={(first(params.name) ?? '').slice(0, 100)} availability={availability} adminTest={adminTest} siteUrl={siteUrl} />}
      </Split>
    </Page>
  );
}
