import type { Deps } from '@/lib/pods/service';
import { createAdminSession, endAdminSession, type AdminSignIn } from './session';
import { clearAdminCookie, clearHintCookie, readAdminCookie, writeAdminCookie, writeHintCookie } from './session-cookie';
import { hintValue } from './two-factor-hint';

/**
 * Sign-in and sign-out for the admin session cookie (src/lib/admin/session.ts). Runs inside the request that signs in
 * or out, where Next's request cookies are writable and are added to that response.
 */

/**
 * After a sign-in was issued: any earlier admin session in this browser ends, whoever signs in now (only when the
 * browser sent the cookie, which a cross-site OAuth callback usually doesn't). Then, for an admins account,
 * createAdminSession ends every earlier session of that account by the database, in this browser and in every other
 * one (intended), and makes a new one when two-factor allows it. An admin account refused for two-factor gets the hint
 * cookie instead. An ordinary sign-in with no admin cookie writes no cookie here.
 */
export async function adminSessionAtSignIn(deps: Pick<Deps, 'db' | 'mailer' | 'now'>, a: AdminSignIn): Promise<void> {
  const old = await readAdminCookie();
  if (old) {
    await endAdminSession(deps, old);
    await clearAdminCookie();
  }
  const r = await createAdminSession(deps, a);
  // The hint cookie is sent only to /admin pages, so it can't be read here. It only ever matches an admin account, so
  // it is cleared when that account gets its session; for everyone else the response is left as Auth.js made it.
  if (r.ok) {
    await writeAdminCookie(r.token);
    await clearHintCookie();
  } else if (r.reason === 'two-factor-off') {
    const hint = hintValue(a);
    if (hint) await writeHintCookie(hint);
  }
}

/** At sign-out: the admin session row and both cookies go. */
export async function adminSessionAtSignOut(deps: Pick<Deps, 'db'>): Promise<void> {
  const cookie = await readAdminCookie();
  if (cookie) {
    await endAdminSession(deps, cookie);
    await clearAdminCookie();
  }
  await clearHintCookie();
}
