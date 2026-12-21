import { MoreDetails } from '@/components/ui/more-details';
import type { Metadata } from 'next';
import btn from '@/components/button.module.css';
import { StateChip } from '@/components/dash/state-chip';
import { Icon } from '@/components/ui/icon';
import { KvList } from '@/components/ui/kv-list';
import { Meter } from '@/components/ui/meter';
import { ProviderLogin } from '@/components/ui/provider-icon';
import { Page, PageHead, pageCss } from '@/components/ui/page';
import { Addr } from '@/components/ui/rec-line';
import { SettingRow } from '@/components/ui/setting-row';
import { ErrorState } from '@/components/ui/states';
import { accountProfile, type AccountProfile } from '@/lib/account/profile';
import { PROVIDER_NAMES } from '@/lib/account/provider-login';
import { requireUser } from '@/lib/auth/require';
import { signOutAction } from '@/lib/auth/sign-out';
import { ageText, dayText } from '@/lib/dates';
import { getDeps } from '@/lib/deps';
import { publicOrigin } from '@/lib/origins';
import { listMyPods } from '@/lib/pods/queries';
import { KEEP_DAYS, USER_IDLE_MONTHS } from '@/lib/retention';
import { DeleteAccount } from './delete-account';
import { NotificationSettings } from './notifications';
import { reservedLine } from './reserved-line';
import s from './account.module.css';

export const metadata: Metadata = { title: 'Account and data', robots: { index: false, follow: false } };

const plural = (n: number) => (n === 1 ? 'pod' : 'pods');

/** Every sign-in linked to the account, oldest first: the provider's mark and the login there. */
function SignIns({ p }: { p: AccountProfile }) {
  if (p.providers.length === 0) return <>None linked</>;
  return (
    <ul className={s.signIns} aria-label="Linked sign-ins">
      {p.providers.map((x) => (
        <li key={`${x.provider}:${x.login}`}>
          <ProviderLogin provider={x.provider} login={x.login} />
        </li>
      ))}
    </ul>
  );
}

/** The account at a glance: who you are, how you sign in, the email we use and since when. */
function identity(p: AccountProfile) {
  return [
    { key: 'login', label: 'Username', value: `@${p.login}` },
    { key: 'signins', label: 'Sign in with', value: <SignIns p={p} /> },
    { key: 'email', label: 'Email', value: p.email ?? 'None shared' },
    { key: 'member', label: 'Podu member since', value: dayText(p.memberSince) },
  ];
}

/** The rest, under More details: the account id, the sign-in account's age, the last sign-in. */
function identityMore(p: AccountProfile, now: Date) {
  // The account date is the first sign-in account's (the one that made the Podu account).
  const first = p.providers[0]?.provider;
  return [
    { key: 'id', label: 'Account id', value: String(p.id) },
    { key: 'gh', label: first ? `On ${PROVIDER_NAMES[first]} since` : 'Account made', value: `${dayText(p.githubSince)} (${ageText(p.githubSince, now)})` },
    { key: 'last', label: 'Last sign-in', value: p.lastSignIn ? dayText(p.lastSignIn) : 'Not recorded' },
  ];
}

/**
 * Account and data: the account and its linked sign-ins, the pod limit with every pod and its countdown,
 * the notification settings, what Podu keeps, and deleting the account. Signed in only; the user's own data only, never
 * an admin's reason.
 */
export default async function AccountPage() {
  const user = await requireUser('/account');
  const deps = getDeps();
  const now = (deps.now ?? (() => new Date()))();
  const [pods, profile] = await Promise.all([listMyPods(deps, user), accountProfile(deps, user.id)]);
  if (!profile)
    return (
      <Page narrow>
        <PageHead title="Account and data" />
        <ErrorState title="We couldn't find your account" retryHref="/account">
          It may have just been deleted. Sign out and sign in again.
        </ErrorState>
      </Page>
    );
  const siteUrl = publicOrigin();

  return (
    <Page narrow>
      <PageHead title="Account and data" sub="Your sign-ins, your pods, the emails we send and the data we keep." />

      <div className={pageCss.panel}>
        <SettingRow level={2} title="Your account" extra={
            <>
              <KvList className={s.kv} items={identity(profile)} />
              <MoreDetails>
                <KvList className={s.kv} items={identityMore(profile, now)} />
              </MoreDetails>
            </>
          }>
          <form action={signOutAction} className={s.signout}>
            <button type="submit" className={`${btn.secondary} ${btn.sm}`}>
              <Icon name="signout" small />
              Sign out
            </button>
          </form>
        </SettingRow>
        <SettingRow
          level={2}
          title="Pod limit"
          extra={
            <>
              <div className={s.meter}>
                <Meter value={pods.length} max={profile.limit} label="Pods used" text={`${pods.length} of ${profile.limit} ${plural(profile.limit)}`} />
              </div>
              {profile.personalLimit && (
                <p className={s.small}>
                  Your account has a personal limit of {profile.limit} {plural(profile.limit)}.
                </p>
              )}
              {pods.length > 0 && (
                <ul className={s.pods} aria-label="Your pods">
                  {pods.map((p) => (
                    <li key={p.name} className={s.pod}>
                      <Addr name={p.name} href={`/pods/${p.name}`} />
                      <span className={s.podState}>
                        <StateChip state={p.state} short />
                        {reservedLine(p) && <span>{reservedLine(p)}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          }
        />
      </div>

      <section className={s.section} aria-labelledby="acct-notify">
        <h2 id="acct-notify" className={s.h2}>
          Notifications
        </h2>
        <div className={pageCss.panel}>
          <NotificationSettings initialHealth={profile.notifyHealth} email={profile.email} />
        </div>
      </section>

      <div className={pageCss.panel}>
        <SettingRow
          level={2}
          title="What we keep"
          extra={
            <>
              <p className={s.small}>
                For each sign-in, the id, username and account date; your email and when you last signed in; your pods and their records; requests you send. Pods are public in
                Look up. Logs and decided requests go after {KEEP_DAYS} days. With no pods and no sign-in for {USER_IDLE_MONTHS} months, we delete the
                account.
              </p>
              <p className={s.small}>
                For a copy of your data, or to fix it, write to <a href="mailto:privacy@podu.dev">privacy@podu.dev</a>. Read the{' '}
                <a href={`${siteUrl}/privacy`}>Privacy Policy</a>.
              </p>
            </>
          }
        />
        <DeleteAccount login={profile.login} pods={pods.length} banned={profile.banned} />
      </div>
    </Page>
  );
}
