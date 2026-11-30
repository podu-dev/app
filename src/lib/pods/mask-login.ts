export const maskActor = (actor: string): string => (actor.startsWith('@') ? `@${maskLogin(actor.slice(1))}` : maskLogin(actor));

export function maskLogin(login: string): string {
  const c = Array.from(login);
  if (c.length === 0) return '****';
  if (c.length <= 4) return `${c[0]}****`;
  return `${c[0]}${c[1]}****${c[c.length - 1]}`;
}
