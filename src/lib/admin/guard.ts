import { sessionUser } from '@/lib/api/http';
import { getDeps } from '@/lib/deps';
import type { Deps, SignedInUser } from '@/lib/pods/service';
import { hashToken, validateAdminSession, validateAdminSessionHash } from './session';
import { readAdminCookie } from './session-cookie';

export async function isAdminUser(deps: Pick<Deps, 'db' | 'now'>, user: SignedInUser | null | undefined): Promise<boolean> {
  if (!user) return false;
  const cookie = await readAdminCookie();
  if (!cookie) return false;
  return validateAdminSession(deps, user, cookie);
}

export async function requireAdmin(): Promise<SignedInUser | null> {
  const user = await sessionUser();
  if (!user) return null;
  return (await isAdminUser(getDeps(), user)) ? user : null;
}

export async function requireAdminSession(): Promise<{ user: SignedInUser; sessionHash: string } | null> {
  const user = await sessionUser();
  if (!user) return null;
  const cookie = await readAdminCookie();
  if (!cookie || !(await validateAdminSession(getDeps(), user, cookie))) return null;
  return { user, sessionHash: hashToken(cookie) };
}

export async function isAdminBySessionHash(deps: Pick<Deps, 'db' | 'now'>, user: SignedInUser | null | undefined, sessionHash: string): Promise<boolean> {
  return validateAdminSessionHash(deps, user, sessionHash);
}
