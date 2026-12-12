export type AutoCheck = { host: string; at: number };

const STALE_MS = 2 * 60_000;

const waiting = new Map<string, AutoCheck>();
const pointedAt = new Map<string, number>();
const listeners = new Set<() => void>();

export function requestAutoCheck(name: string, host: string, at = Date.now()): void {
  waiting.set(name, { host, at });
  pointedAt.set(name, at);
  for (const l of [...listeners]) l();
}

export function takeAutoCheck(name: string, now = Date.now()): AutoCheck | null {
  const r = waiting.get(name) ?? null;
  waiting.delete(name);
  return r && now - r.at < STALE_MS ? r : null;
}

export const lastPointed = (name: string): number | null => pointedAt.get(name) ?? null;

export function onAutoCheck(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetAutoCheck(): void {
  waiting.clear();
  pointedAt.clear();
  listeners.clear();
}
