import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { sessionUser } from '@/lib/api/http';
import { safeCallback } from '@/lib/auth/callback-url';
import { Wordmark } from '@/components/wordmark';
import { Badge } from '@/components/ui/badge';
import { Icon } from '@/components/ui/icon';
import { Addr, RecLine } from '@/components/ui/rec-line';
import { publicOrigin } from '@/lib/origins';
import { LIMITS } from '@/lib/pods/constants';
import { effectivePodLimit } from '@/lib/pods/service';
import { enabledProviders } from '@/lib/auth/providers';
import { PROVIDER_LABELS } from '@/lib/auth/provider-ids';
import { ProviderIcon } from '@/components/ui/provider-icon';
import { signInWithGitHub, signInWithGitLab } from './actions';
import { readSignInNotice } from '@/lib/auth/signin-notice';
import { ACCESS_DENIED_TEXT, NOTICE_TEXT } from './errors';
import s from './signin.module.css';

export const metadata: Metadata = {
  title: 'Sign in',
  description: 'Sign in to Podu to claim and manage your podu.dev pods.',
  robots: { index: false, follow: false },
  alternates: { canonical: '/signin' },
};

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Auth.js sends errors here (pages.error) as ?error=<code>. Known codes get a sentence; the raw value is never shown. */
function errorText(code: string | undefined): string | null {
  if (!code) return null;
  if (code === 'AccessDenied') return ACCESS_DENIED_TEXT;
  return "Sign-in didn't work this time. Please try again.";
}

/**
 * The dashboard's front door: a night panel about Podu beside the sign-in column, which is
 * main#main. No header: the panel carries the wordmark. Signed in → straight to the sanitised callbackUrl (or My Pods). Signed out → one
 * POST form per provider that is turned on ("Sign in with GitHub", "Sign in with GitLab"; src/app/(slim)/signin/actions.ts).
 * The intro and the account-age rule name the providers that are turned on.
 */
export default async function SignInPage({ searchParams }: Props) {
  const [params, user, notice] = await Promise.all([searchParams, sessionUser(), readSignInNotice()]);
  const callbackUrl = safeCallback(first(params.callbackUrl));
  if (user) redirect(callbackUrl);
  // A refusal's reason comes in the sign-in notice cookie; ?error= (Auth.js's own, newer when present) wins.
  const error = errorText(first(params.error)) ?? (notice ? NOTICE_TEXT[notice] : null);
  const www = publicOrigin();
  const enabled = enabledProviders().map((p) => p.id);
  const gitlab = enabled.includes('gitlab');
  const names = enabled.map((id) => PROVIDER_LABELS[id]).join(' or ');
  return (
    <div className={s.page}>
      <section className={s.hero} aria-label="About Podu">
        <Wordmark tone="paper" width={84} />
        <div className={s.heroText}>
          <p className={s.heroTitle}>Your pod on the internet.</p>
          <p className={s.heroLead}>
            Claim a short address like <Addr name="you" /> and point it at Vercel, Netlify, GitHub Pages or your own server.
          </p>
        </div>
        <ul className={s.examples} aria-label="Example pods">
          <li>
            <RecLine from={<Addr name="alice" />} target="alice-portfolio.vercel.app" />
            <Badge tone="ok" dot>
              Live
            </Badge>
          </li>
          <li className={s.secondExample}>
            <RecLine from={<Addr name="alice-docs" />} target="alice.github.io" />
            <span className={s.heroSmall}>GitHub Pages</span>
          </li>
        </ul>
      </section>
      <main id="main" className={s.side}>
        <div className={s.signin}>
          <div className={s.head}>
            <h1 className={s.h1}>Sign in to Podu</h1>
            <p className={s.intro}>
              Use your {names} account.{enabled.length > 1 && ' Same email, same Podu account.'}
            </p>
          </div>
          {error && (
            <p role="alert" className={s.error}>
              {error}
            </p>
          )}
          <form action={signInWithGitHub} className={s.form}>
            <input type="hidden" name="callbackUrl" value={callbackUrl} />
            <button type="submit" className={s.github}>
              <ProviderIcon provider="github" size={20} />
              Sign in with GitHub
            </button>
          </form>
          {gitlab && (
            <form action={signInWithGitLab} className={s.form}>
              <input type="hidden" name="callbackUrl" value={callbackUrl} />
              <button type="submit" className={s.github}>
                <ProviderIcon provider="gitlab" size={20} />
                Sign in with GitLab
              </button>
            </form>
          )}
          <ul className={`${s.rules} ${s.links}`}>
            <li>
              <Icon name="tick" small />
              <span>
                Your {names} account must be at least {LIMITS.minAccountAgeDays} days old.
              </span>
            </li>
            <li>
              <Icon name="tick" small />
              <span>Up to {effectivePodLimit({ podLimit: null })} pods per account.</span>
            </li>
            <li>
              <Icon name="flag" small />
              <span>
                Reporting a pod? <Link href="/report">Report abuse</Link>, no account needed.
              </span>
            </li>
          </ul>
          <p className={`${s.small} ${s.terms} ${s.links}`}>
            By signing in you agree to the <a href={`${www}/terms`}>Terms</a> and the <a href={`${www}/rules`}>Rules</a>, and confirm you&apos;ve read the{' '}
            <a href={`${www}/privacy`}>Privacy Policy</a>.
          </p>
        </div>
      </main>
    </div>
  );
}
