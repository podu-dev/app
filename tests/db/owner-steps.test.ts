/**
 * The owner's setup notes (a markdown file kept next to the app, outside this repo) hold SQL the owner pastes into
 * the database console: check, add and remove admins, list and end admin sessions, create and remove the podu_app
 * role. This test pulls every ```sql block out of that file and runs them in order on a PGlite database migrated the
 * way production was (users first, then the multi-login migration), with the <placeholders> filled in, and checks
 * what each one does. Where the file is absent (a published copy of the app), the test is skipped.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite, Results } from '@electric-sql/pglite';
import { createTestDbAt } from '../helpers/db';

const STEPS_FILE = resolve(process.cwd(), '..', '..', 'docs', 'OWNER-STEPS-2026-11-25.md');
const present = existsSync(STEPS_FILE);
if (!present) console.warn(`owner-steps: ${STEPS_FILE} not found, skipping (expected in a published copy)`);

/** Every ```sql block, keyed by its first line (a `-- ` comment naming it). */
function sqlBlocks(md: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of md.matchAll(/^```sql\n([\s\S]*?)^```$/gm)) {
    const body = m[1];
    const key = body.split('\n')[0];
    if (!key.startsWith('-- ')) throw new Error(`a sql block must start with a "-- " comment naming it: ${key}`);
    if (out.has(key)) throw new Error(`two sql blocks named ${key}`);
    out.set(key, body);
  }
  return out;
}

const OWNER = 108043975;
const ALICE = 77;
const BOB = 78;
const HASH = (ch: string) => ch.repeat(64);
const PASSWORD = 'test-only-password-0123456789';
const APP_ROLE = 'scripts/sql/app-role.sql';
const APP_ROLE_UNDO = 'scripts/sql/app-role-undo.sql';

const blocks = present ? sqlBlocks(readFileSync(STEPS_FILE, 'utf8')) : new Map<string, string>();
const block = (key: string) => {
  const b = blocks.get(key);
  if (b === undefined) throw new Error(`no sql block named "${key}"`);
  return b;
};

/** The owner's placeholders, each replaced by a test value; anything else in angle brackets is an error. */
function fill(sql: string, values: Record<string, string> = {}): string {
  let out = sql;
  for (const [k, v] of Object.entries(values)) out = out.split(k).join(v);
  const left = out.match(/<[a-z][a-z ]*>/g);
  if (left) throw new Error(`unfilled placeholder ${left.join(', ')}`);
  return out;
}

let c: PGlite;
/** Runs a block; returns the rows of its last statement that returned rows. */
async function run(sql: string): Promise<Record<string, unknown>[]> {
  const results: Results[] = await c.exec(sql);
  const withRows = results.filter((r) => r.fields.length > 0);
  return (withRows.at(-1)?.rows ?? []) as Record<string, unknown>[];
}
const all = async (q: string) => (await c.query<Record<string, unknown>>(q)).rows;
const sessions = async () => (await all(`select token_hash, provider_account_id from admin_sessions order by token_hash`)).map((r) => r.provider_account_id);
async function addSession(ch: string, accountId: number) {
  await c.query(`insert into admin_sessions (token_hash, provider, provider_account_id, expires_at) values ($1, 'github', $2, now() + interval '12 hours')`, [HASH(ch), String(accountId)]);
}

describe.skipIf(!present)('owner steps: every sql block runs and does what the text says', () => {
  beforeAll(async () => {
    // Production had users before the multi-login migration: migrate up to the one before it, add users, then the rest.
    const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as { entries: { idx: number; tag: string }[] };
    const before = journal.entries.find((e) => e.tag.endsWith('_multi_login'))!.idx - 1;
    const at = await createTestDbAt(before);
    c = at.client;
    await c.query(
      `insert into users (id, login, gh_created_at) values ($1, 'owner-login', now() - interval '3 years'), ($2, 'alice', now() - interval '2 years'), ($3, 'bob', now() - interval '1 year')`,
      [OWNER, ALICE, BOB],
    );
    await at.migrateRest();
  });

  it('has exactly the blocks this test knows, and the role blocks match the scripts in the repo', () => {
    expect([...blocks.keys()]).toEqual([
      '-- Check the migration',
      '-- Check the admins rows',
      '-- Check the guard on admins',
      '-- Check the guard refuses a write',
      '-- Look at recent admin sign-ins',
      '-- Find the account to make an admin',
      '-- Add an admin',
      '-- Remove an admin',
      '-- List admin sessions',
      '-- End one admin session',
      '-- End every admin session',
      readFileSync(APP_ROLE, 'utf8').split('\n')[0],
      '-- Check the podu_app role',
      readFileSync(APP_ROLE_UNDO, 'utf8').split('\n')[0],
      '-- Check podu_app is gone',
    ]);
    expect(block(readFileSync(APP_ROLE, 'utf8').split('\n')[0]).trim()).toBe(readFileSync(APP_ROLE, 'utf8').trim());
    expect(block(readFileSync(APP_ROLE_UNDO, 'utf8').split('\n')[0]).trim()).toBe(readFileSync(APP_ROLE_UNDO, 'utf8').trim());
  });

  it('step 4: the migration count matches the migration files, and every user has its GitHub account', async () => {
    const files = (JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as { entries: unknown[] }).entries.length;
    const results = await c.exec(fill(block('-- Check the migration')));
    expect(results[0].rows).toEqual([{ migrations: files }]);
    expect(results[1].rows).toEqual([{ users: 3, github_accounts: 3 }]);
  });

  it('step 5: the owner row is there, both triggers exist, and a write without the switch is refused', async () => {
    expect(await run(fill(block('-- Check the admins rows')))).toEqual([
      expect.objectContaining({ provider: 'github', provider_account_id: String(OWNER), user_id: OWNER, login: 'owner-login' }),
    ]);
    expect(await run(fill(block('-- Check the guard on admins')))).toEqual([{ tgname: 'admins_guard_rows' }, { tgname: 'admins_guard_truncate' }]);
    await expect(c.exec(fill(block('-- Check the guard refuses a write')))).rejects.toThrow(/admins can only be changed by the owner with raw SQL/);
  });

  it('step 6: recent admin sign-ins come from the audit log, newest first', async () => {
    await c.query(
      `insert into audit_log (user_id, actor, action, after, created_at) values ($1, '@owner-login', 'admin_sign_in', '{"provider":"github","twoFactor":"on"}', now() - interval '1 hour'), ($1, '@owner-login', 'admin_sign_in', '{"provider":"github","twoFactor":"not_reported"}', now()), ($1, '@owner-login', 'claim', null, now())`,
      [OWNER],
    );
    const rows = await run(fill(block('-- Look at recent admin sign-ins')));
    expect(rows.map((r) => r.after)).toEqual([
      { provider: 'github', twoFactor: 'not_reported' },
      { provider: 'github', twoFactor: 'on' },
    ]);
  });

  it('step 7: find an account (any case), add it as an admin, list and end sessions, remove the admin', async () => {
    expect(await run(fill(block('-- Find the account to make an admin'), { '<login>': 'ALICE' }))).toEqual([
      { provider: 'github', provider_account_id: String(ALICE), user_id: ALICE, login: 'alice', banned_at: null },
    ]);

    await run(fill(block('-- Add an admin'), { '<why>': 'Helps with reports', '<provider account id>': String(ALICE) }));
    const admins = await run(fill(block('-- Check the admins rows')));
    expect(admins.map((r) => [r.provider_account_id, r.user_id, r.note])).toEqual([
      [String(OWNER), OWNER, expect.any(String)],
      [String(ALICE), ALICE, 'Helps with reports'],
    ]);
    // The switch lasted only for that transaction.
    await expect(c.exec(`update admins set note = 'x'`)).rejects.toThrow(/admins can only be changed/);
    // An account id that isn't a GitHub sign-in account adds nothing.
    await run(fill(block('-- Add an admin'), { '<why>': 'nobody', '<provider account id>': '999' }));
    expect(await all(`select count(*)::int as n from admins`)).toEqual([{ n: 2 }]);

    await addSession('a', OWNER);
    await addSession('b', ALICE);
    await addSession('c', ALICE);
    await addSession('d', OWNER);
    const listed = await run(fill(block('-- List admin sessions')));
    expect(listed).toHaveLength(4);
    expect(listed[0]).toEqual(expect.objectContaining({ token_hash: expect.stringMatching(/^[0-9a-f]{64}$/), provider: 'github', note: expect.any(String) }));

    await run(fill(block('-- End one admin session'), { '<token hash>': HASH('b') }));
    expect(await sessions()).toEqual([String(OWNER), String(ALICE), String(OWNER)]);

    // Removing an admin ends that account's sessions too, and leaves the user and the owner alone.
    await run(fill(block('-- Remove an admin'), { '<provider account id>': String(ALICE) }));
    expect((await run(fill(block('-- Check the admins rows')))).map((r) => r.provider_account_id)).toEqual([String(OWNER)]);
    expect(await sessions()).toEqual([String(OWNER), String(OWNER)]);
    expect(await all(`select login from users where id = ${ALICE}`)).toEqual([{ login: 'alice' }]);
    await expect(c.exec(`delete from admins`)).rejects.toThrow(/admins can only be changed/);

    await run(fill(block('-- End every admin session')));
    expect(await sessions()).toEqual([]);
    expect(await all(`select count(*)::int as n from admins`)).toEqual([{ n: 1 }]);
  });

  it('step 8: the role block refuses the placeholder, then makes podu_app read-only on admins; the undo removes it', async () => {
    const roleKey = readFileSync(APP_ROLE, 'utf8').split('\n')[0];
    const undoKey = readFileSync(APP_ROLE_UNDO, 'utf8').split('\n')[0];
    const gone = async () => run(fill(block('-- Check podu_app is gone')));

    await expect(c.exec(fill(block(roleKey)))).rejects.toThrow(/Replace CHANGE-ME-choose-a-password/);
    expect(await gone()).toEqual([{ roles: 0 }]);

    const withPassword = fill(block(roleKey)).replace("'CHANGE-ME-choose-a-password'", `'${PASSWORD}'`);
    await c.exec(withPassword);
    const checks = await c.exec(fill(block('-- Check the podu_app role')));
    expect(checks[0].rows).toEqual([{ rolname: 'podu_app', rolcanlogin: true, rolsuper: false, rolbypassrls: false, rolcreaterole: false }]);
    expect(checks[1].rows).toEqual([
      { table_name: 'admin_sessions', rights: 'DELETE, INSERT, SELECT, UPDATE' },
      { table_name: 'admins', rights: 'SELECT' },
      { table_name: 'pods', rights: 'DELETE, INSERT, SELECT, UPDATE' },
      { table_name: 'users', rights: 'DELETE, INSERT, SELECT, UPDATE' },
    ]);
    // As podu_app: admins reads, but no write gets through, even with the owner switch.
    try {
      await c.exec('SET ROLE podu_app');
      expect((await c.query(`select count(*)::int as n from admins`)).rows).toEqual([{ n: 1 }]);
      await expect(c.exec(`BEGIN; SET LOCAL podu.allow_admin_change = 'on'; insert into admins (provider, provider_account_id, user_id, note) values ('github', '${BOB}', ${BOB}, 'me'); COMMIT;`)).rejects.toThrow(/permission denied/);
    } finally {
      await c.exec('ROLLBACK').catch(() => {});
      await c.exec('RESET ROLE');
    }

    await c.exec(fill(block(undoKey)));
    expect(await gone()).toEqual([{ roles: 0 }]);
    await c.exec(fill(block(undoKey)));
    expect(await gone()).toEqual([{ roles: 0 }]);
  });
});
