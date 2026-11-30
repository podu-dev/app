type User = { id?: unknown; login?: unknown; provider?: unknown; providerAccountId?: unknown };

export function withSignIn<T>(session: T): T {
  const s = session as { user?: User } | null | undefined;
  if (!s?.user || 'provider' in s.user || 'providerAccountId' in s.user) return session;
  return { ...s, user: { ...s.user, provider: 'github', providerAccountId: String(s.user.id) } } as T;
}

type SignIn = { id: number; provider: string; providerAccountId: string };
const fakeAdminIds = new Set<number>();

export function setFakeAdmins(...ids: number[]) {
  fakeAdminIds.clear();
  for (const id of ids) fakeAdminIds.add(id);
}

export async function fakeIsAdminUser(_db: unknown, u: SignIn | null | undefined): Promise<boolean> {
  return !!u && fakeAdminIds.has(u.id) && u.provider === 'github' && u.providerAccountId === String(u.id);
}

export function asSignedIn<T extends { id: number } | null | undefined>(user: T): T {
  if (!user) return user;
  return withSignIn({ user }).user;
}
