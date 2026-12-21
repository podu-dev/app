'use server';

import { signOut } from '@/auth';
import { adminSessionAtSignOut } from '@/lib/admin/session-flow';
import { getDeps } from '@/lib/deps';

/**
 * The user menu's "Sign out": a POST (Next.js server action, so Auth.js's CSRF rules hold), never a GET link. Ends the
 * session and goes to the sign-in page. The admin session (its row and cookie) ends first.
 */
export async function signOutAction(): Promise<void> {
  await adminSessionAtSignOut(getDeps());
  await signOut({ redirectTo: '/signin' });
}
