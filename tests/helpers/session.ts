/**
 * Test sessions. A real session always carries the account the user signed in with (src/lib/auth/config.ts). Tests that
 * mock `auth()` with only `{ id, login }` get the GitHub account with the user's own id, which is what every user made
 * through GitHub has (and what an older session is upgraded to). A test that sets `provider` / `providerAccountId`
 * itself keeps them.
 */
type User = { id?: unknown; login?: unknown; provider?: unknown; providerAccountId?: unknown };

export function withSignIn<T>(session: T): T {
  const s = session as { user?: User } | null | undefined;
  if (!s?.user || 'provider' in s.user || 'providerAccountId' in s.user) return session;
  return { ...s, user: { ...s.user, provider: 'github', providerAccountId: String(s.user.id) } } as T;
}

type SignIn = { id: number; provider: string; providerAccountId: string };
const fakeAdminIds = new Set<number>();

/**
 * For tests that mock the database (`getDeps` returns a stub): a stand-in for the whole admin check (isAdminUser: the
 * admins row and a live admin session), true for the GitHub account of each of these user ids. Use with
 * `vi.mock('@/lib/admin/guard', async (orig) => ({ ...(await orig()), isAdminUser: (await import('../helpers/session')).fakeIsAdminUser }))`.
 */
export function setFakeAdmins(...ids: number[]) {
  fakeAdminIds.clear();
  for (const id of ids) fakeAdminIds.add(id);
}

export async function fakeIsAdminUser(_db: unknown, u: SignIn | null | undefined): Promise<boolean> {
  return !!u && fakeAdminIds.has(u.id) && u.provider === 'github' && u.providerAccountId === String(u.id);
}

/** For tests that mock sessionUser() with `{ id, login }`: the same user signed in through its own GitHub account. */
export function asSignedIn<T extends { id: number } | null | undefined>(user: T): T {
  if (!user) return user;
  return withSignIn({ user }).user;
}
