/**
 * The browser's admin cookies for tests. Every test file runs with src/lib/admin/session-cookie.ts replaced by this
 * jar (tests/setup-admin-cookie.ts), because Next's request cookies exist only inside a request. The real module is
 * tested on its own in tests/admin/session-cookie.test.ts.
 */
export const jar: { session: string | null; hint: string | null } = { session: null, hint: null };

/** Puts this admin session token in the jar (null: no admin cookie). */
export function setAdminCookie(token: string | null) {
  jar.session = token;
}

export function clearJar() {
  jar.session = null;
  jar.hint = null;
}
