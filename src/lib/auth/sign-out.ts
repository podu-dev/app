'use server';

import { signOut } from '@/auth';
import { adminSessionAtSignOut } from '@/lib/admin/session-flow';
import { getDeps } from '@/lib/deps';

export async function signOutAction(): Promise<void> {
  await adminSessionAtSignOut(getDeps());
  await signOut({ redirectTo: '/signin' });
}
