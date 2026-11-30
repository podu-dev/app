export const jar: { session: string | null; hint: string | null } = { session: null, hint: null };

export function setAdminCookie(token: string | null) {
  jar.session = token;
}

export function clearJar() {
  jar.session = null;
  jar.hint = null;
}
