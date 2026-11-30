import type { Deps } from '@/lib/pods/service';
import { createAdminSession, endAdminSession, type AdminSignIn } from './session';
import { clearAdminCookie, clearHintCookie, readAdminCookie, writeAdminCookie, writeHintCookie } from './session-cookie';
import { hintValue } from './two-factor-hint';

export async function adminSessionAtSignIn(deps: Pick<Deps, 'db' | 'mailer' | 'now'>, a: AdminSignIn): Promise<void> {
  const old = await readAdminCookie();
  if (old) {
    await endAdminSession(deps, old);
    await clearAdminCookie();
  }
  const r = await createAdminSession(deps, a);
  if (r.ok) {
    await writeAdminCookie(r.token);
    await clearHintCookie();
  } else if (r.reason === 'two-factor-off') {
    const hint = hintValue(a);
    if (hint) await writeHintCookie(hint);
  }
}

export async function adminSessionAtSignOut(deps: Pick<Deps, 'db'>): Promise<void> {
  const cookie = await readAdminCookie();
  if (cookie) {
    await endAdminSession(deps, cookie);
    await clearAdminCookie();
  }
  await clearHintCookie();
}
