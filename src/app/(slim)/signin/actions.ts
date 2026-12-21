'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { signIn } from '@/auth';
import { limitByIp, SIGN_IN_LIMIT } from '@/lib/api/limit';
import { safeCallback } from '@/lib/auth/callback-url';
import type { ProviderId } from '@/lib/auth/provider-ids';
import { enabledProvider } from '@/lib/auth/providers';
import { getDeps } from '@/lib/deps';
import { clearSignInNotice, writeSignInNotice } from '@/lib/auth/signin-notice';

/**
 * The sign-in buttons' actions: a POST (Next.js server action, so Auth.js's CSRF rules hold) that starts the provider's
 * sign-in and comes back to the sanitised callbackUrl. Never a GET link to /api/auth/signin/<provider>: Auth.js v5
 * answers that with error=Configuration. It calls Auth.js in-process, so it counts against the same per-address
 * sign-in limit as /api/auth (SIGN_IN_LIMIT); over it, back to /signin with a fixed message (in the sign-in notice cookie,
 * never the URL) instead of to the provider. Starting a sign-in clears any earlier notice.
 * A provider that is not turned on goes back to /signin.
 */
async function startSignIn(provider: ProviderId, form: FormData): Promise<void> {
  const raw = form.get('callbackUrl');
  const callbackUrl = safeCallback(typeof raw === 'string' ? raw : null);
  if (!enabledProvider(provider)) redirect(`/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  if (await limitByIp(getDeps(), { headers: await headers() }, SIGN_IN_LIMIT)) {
    await writeSignInNotice('RateLimited');
    redirect(`/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  }
  await clearSignInNotice();
  await signIn(provider, { redirectTo: callbackUrl });
}

export async function signInWithGitHub(form: FormData): Promise<void> {
  await startSignIn('github', form);
}

export async function signInWithGitLab(form: FormData): Promise<void> {
  await startSignIn('gitlab', form);
}
