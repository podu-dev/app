/** An audit actor ("@alice") masked after its "@" ("@al****e"). */
export const maskActor = (actor: string): string => (actor.startsWith('@') ? `@${maskLogin(actor.slice(1))}` : maskLogin(actor));

/**
 * A username as Look up shows it (usernames are not public). Always four stars, so the length is
 * hidden: longer logins keep their first two and last character ("Ia****l"), four or fewer only the first ("b****").
 * Applied on the server to the owner and history fields. Records are shown as they are (they are public in DNS
 * anyway), so a target like `you.github.io` still carries a username.
 */
export function maskLogin(login: string): string {
  const c = Array.from(login);
  if (c.length === 0) return '****';
  if (c.length <= 4) return `${c[0]}****`;
  return `${c[0]}${c[1]}****${c[c.length - 1]}`;
}
