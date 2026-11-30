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
