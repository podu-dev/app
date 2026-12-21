import { eq, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { aiUsage } from '@/db/schema';

/**
 * What the AI page check spends, per calendar month (UTC), and the monthly cap. Once a month's spend reaches the cap,
 * no more checks run until the next month. Counts and money only.
 */

export const DEFAULT_MONTHLY_CAP_USD = 10;
/** Price per million tokens in US dollars: the same number is micro-dollars per token. */
export const PRICE_USD_PER_MTOK = { input: 0.1, output: 0.5 } as const;

export type TokenUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

/** 'YYYY-MM' of `now` in UTC. */
export const monthKey = (now: Date): string => now.toISOString().slice(0, 7);

/** All input tokens, cache reads and writes included (counted at the input price as an upper bound). */
export const inputTokensOf = (u: TokenUsage): number => u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);

/** One call's cost in micro-dollars, rounded up. */
export function costMicroUsd(u: TokenUsage): number {
  return Math.ceil(inputTokensOf(u) * PRICE_USD_PER_MTOK.input + u.output_tokens * PRICE_USD_PER_MTOK.output);
}

/** The cap from AI_CHECK_MONTHLY_CAP_USD (default 10); a value that is not a number of zero or more uses the default. */
export function monthlyCapUsd(env: Record<string, string | undefined> = process.env): number {
  const raw = env.AI_CHECK_MONTHLY_CAP_USD?.trim();
  if (!raw) return DEFAULT_MONTHLY_CAP_USD;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MONTHLY_CAP_USD;
}

/** This month's spend in micro-dollars (0 when nothing was spent yet). */
export async function monthSpendMicroUsd(db: Db, now: Date): Promise<number> {
  const [row] = await db.select({ cost: aiUsage.costMicroUsd }).from(aiUsage).where(eq(aiUsage.month, monthKey(now)));
  return row?.cost ?? 0;
}

/** True when this month's spend has reached the cap. */
export async function capReached(db: Db, now: Date, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  return (await monthSpendMicroUsd(db, now)) >= monthlyCapUsd(env) * 1_000_000;
}

/** Adds one call to the month's row in one atomic upsert, so parallel calls never lose a count. */
export async function recordUsage(db: Db, now: Date, u: TokenUsage): Promise<void> {
  const input = inputTokensOf(u);
  const cost = costMicroUsd(u);
  await db
    .insert(aiUsage)
    .values({ month: monthKey(now), calls: 1, inputTokens: input, outputTokens: u.output_tokens, costMicroUsd: cost, updatedAt: now })
    .onConflictDoUpdate({
      target: aiUsage.month,
      set: {
        calls: sql`${aiUsage.calls} + 1`,
        inputTokens: sql`${aiUsage.inputTokens} + ${input}`,
        outputTokens: sql`${aiUsage.outputTokens} + ${u.output_tokens}`,
        costMicroUsd: sql`${aiUsage.costMicroUsd} + ${cost}`,
        updatedAt: now,
      },
    });
}

export type AiCheckStatus = {
  /** on: a key is set and the month is under the cap. off: no key. paused: the monthly cap is reached. */
  state: 'on' | 'off' | 'paused';
  spentUsd: number;
  capUsd: number;
  calls: number;
};

/** For Admin › System: whether the check runs, and this month's spend against the cap. Never reads the key's value out. */
export async function aiCheckStatus(db: Db, now: Date, env: Record<string, string | undefined> = process.env): Promise<AiCheckStatus> {
  const [row] = await db.select({ cost: aiUsage.costMicroUsd, calls: aiUsage.calls }).from(aiUsage).where(eq(aiUsage.month, monthKey(now)));
  const spent = row?.cost ?? 0;
  const capUsd = monthlyCapUsd(env);
  const hasKey = Boolean(env.ANTHROPIC_API_KEY?.trim());
  const state = !hasKey ? 'off' : spent >= capUsd * 1_000_000 ? 'paused' : 'on';
  return { state, spentUsd: spent / 1_000_000, capUsd, calls: row?.calls ?? 0 };
}
