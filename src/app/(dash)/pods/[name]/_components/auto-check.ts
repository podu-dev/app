/**
 * After Point it saves, Check now runs once by itself. Point it and Check now sit in different sections (and Check now
 * only appears once a reserved pod is pointed, after the refresh), so the save leaves a request here and Check now takes
 * it: on mount, or at once if it is already on the page. Taking it removes it, so it runs once, never on every render.
 * When each pod was last pointed is kept for this page session, for "Your host may need a few minutes to set up HTTPS".
 */
export type AutoCheck = { host: string; at: number };

/** A request no Check now took within this long (the refresh failed, say) is dropped, never run on a later visit. */
const STALE_MS = 2 * 60_000;

const waiting = new Map<string, AutoCheck>();
const pointedAt = new Map<string, number>();
const listeners = new Set<() => void>();

/** Point it saved `name` (DNS confirmed): ask Check now to run once. */
export function requestAutoCheck(name: string, host: string, at = Date.now()): void {
  waiting.set(name, { host, at });
  pointedAt.set(name, at);
  for (const l of [...listeners]) l();
}

/** The waiting request for `name`, removed as it is taken; null when none, or when it is stale. */
export function takeAutoCheck(name: string, now = Date.now()): AutoCheck | null {
  const r = waiting.get(name) ?? null;
  waiting.delete(name);
  return r && now - r.at < STALE_MS ? r : null;
}

/** When `name` was last pointed in this page session, or null. */
export const lastPointed = (name: string): number | null => pointedAt.get(name) ?? null;

export function onAutoCheck(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests only: start clean. */
export function resetAutoCheck(): void {
  waiting.clear();
  pointedAt.clear();
  listeners.clear();
}
