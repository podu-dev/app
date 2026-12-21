import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import type { Db } from '@/db/client';
import { aiUsage } from '@/db/schema';
import { aiClientFrom, checkPodPage } from '@/lib/security/ai-page-check';
import { createTestDb } from '../helpers/db';

/**
 * The check through the real SDK client, with only its network replaced: a cut-off or refused answer must be stored as
 * unreadable and its cost recorded, never thrown away (which would skip the monthly cap and call again every run).
 */

const NOW = new Date('2027-03-01T12:00:00Z');

type Block = { type: 'text'; text: string } | { type: 'thinking'; thinking: string; signature: string };

/** A real Anthropic client whose network answers with one fixed message. Records what was sent. */
function realClient(stop: string, content: Block[]) {
  const sent: Record<string, unknown>[] = [];
  const f = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(
      JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 4000, output_tokens: 1024 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;
  return { client: aiClientFrom(new Anthropic({ apiKey: 'test-not-a-key', fetch: f, maxRetries: 0 })), sent };
}
const page = (async () => new Response('<title>x</title>hello', { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch;
const thinking: Block = { type: 'thinking', thinking: 'Looks like a plain page.', signature: 'sig' };

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const run = (client: ReturnType<typeof realClient>['client']) => checkPodPage({ db, now: () => NOW, ai: client, fetch: page, env: {} }, 'demo');

describe('checkPodPage with the real SDK client', () => {
  it.each([
    ['max_tokens', [thinking, { type: 'text', text: '{"verdict":"clean","brand":null,"reason":"aaaa' }]],
    ['refusal', [{ type: 'text', text: 'I cannot help with that.' }]],
  ] as [string, Block[]][])('%s: stored as unreadable and the call is billed', async (stop, content) => {
    const r = await run(realClient(stop, content).client);
    expect(r).toMatchObject({ verdict: 'unreadable', url: 'https://demo.podu.dev/' });
    const [row] = await db.select().from(aiUsage);
    expect(row.calls).toBe(1);
    expect(row.costMicroUsd).toBeGreaterThan(0);
  });

  it('an answer that is not the schema (or not JSON) is unreadable and billed', async () => {
    expect(await run(realClient('end_turn', [{ type: 'text', text: '{"verdict":"maybe"}' }]).client)).toMatchObject({ verdict: 'unreadable' });
    expect(await run(realClient('end_turn', [{ type: 'text', text: 'not json' }]).client)).toMatchObject({ verdict: 'unreadable' });
    expect(await run(realClient('end_turn', [thinking]).client)).toMatchObject({ verdict: 'unreadable' });
    expect((await db.select().from(aiUsage))[0].calls).toBe(3);
  });

  it('a normal answer (after a thinking block) stores the verdict; the request carries the JSON schema format', async () => {
    const { client, sent } = realClient('end_turn', [thinking, { type: 'text', text: JSON.stringify({ verdict: 'phishing', brand: 'Example Bank', reason: 'A bank login form.' }) }]);
    expect(await run(client)).toEqual({ at: NOW.toISOString(), verdict: 'phishing', brand: 'Example Bank', reason: 'A bank login form.', url: 'https://demo.podu.dev/' });
    expect(sent[0]).toMatchObject({ max_tokens: 2048, output_config: { effort: 'low', format: { type: 'json_schema' } } });
    expect((sent[0].output_config as { format: { schema: object } }).format.schema).toMatchObject({ type: 'object' });
    expect((await db.select().from(aiUsage))[0].calls).toBe(1);
  });
});
