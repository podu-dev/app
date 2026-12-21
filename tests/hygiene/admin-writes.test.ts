/**
 * Who may open Admin lives in the admins table, set by the owner with raw SQL only. App code and scripts never write
 * it, never turn on the database setting that permits a write, never touch the unused users.is_admin column and never
 * read the old ADMIN_GITHUB_IDS env list. Only migrations (drizzle/) and the role scripts (scripts/sql/*.sql, grants
 * only) may name these writes; tests and docs are not scanned.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOTS = ['src', 'scripts'];
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|py|sh|sql)$/;
const skipped = (path: string) => /^scripts\/sql\/[^/]+\.sql$/.test(path);

/** A reference to the admins table: a quoted or schema-qualified name, or a drizzle `${admins}` in a sql template. */
const ADMINS = String.raw`(?:(?:"?public"?\.)?"?admins"?|\$\{\s*(?:\w+\.)?admins\s*\})(?![\w$])`;
const ADMINS_WRITE: [string, RegExp][] = [
  ['drizzle write to admins', /\.(?:insert|update|delete)\(\s*(?:\w+\.)?admins\s*\)/],
  ['admins imported under another name', /\badmins\s+as\s+\w+/],
  ['SQL insert into admins', new RegExp(String.raw`\binsert\s+into\s+${ADMINS}`, 'i')],
  ['SQL update of admins', new RegExp(String.raw`\bupdate\s+(?:only\s+)?${ADMINS}`, 'i')],
  ['SQL delete from admins', new RegExp(String.raw`\bdelete\s+from\s+(?:only\s+)?${ADMINS}`, 'i')],
  ['SQL truncate of admins', new RegExp(String.raw`\btruncate\s+(?:table\s+)?(?:only\s+)?${ADMINS}`, 'i')],
  ['admin change setting', /allow_admin_change/],
];
const IS_ADMIN: [string, RegExp][] = [
  ['isAdmin field set', /\bisAdmin\s*:/],
  ['users.isAdmin used', /\busers\.isAdmin\b/],
  ['is_admin assigned', /\bis_admin\s*=(?!=)/i],
  ['is_admin in an insert', /\binsert\s+into\s+"?users"?\s*\([^)]*\bis_admin\b/i],
];
const ENV_LIST: [string, RegExp][] = [
  ['ADMIN_GITHUB_IDS read', /(?:\.|\[\s*['"`])ADMIN_GITHUB_IDS\b/],
  ['ADMIN_GITHUB_IDS named as a string', /['"`]ADMIN_GITHUB_IDS['"`]/],
  ['ADMIN_GITHUB_IDS destructured', /\{[^}]*\bADMIN_GITHUB_IDS\b[^}]*\}\s*=/],
];

/** Files allowed to match one rule set. Empty: no exceptions are left. */
const TEMPORARY_ALLOW: Record<'isAdmin' | 'envList', string[]> = { isAdmin: [], envList: [] };
/** The column definition itself. */
const SCHEMA = 'src/db/schema.ts';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : CODE.test(path) && !skipped(path) ? [path] : [];
  });
}

/** Every file under `dir`, whatever its type (the old env list must not appear even in a text or SQL file). */
function everyFile(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? everyFile(path) : [path];
  });
}

/** Every `path:line: kind` match of `rules` in the scanned sources, except in `allowed` files. */
function scan(sources: { path: string; text: string }[], rules: [string, RegExp][], allowed: string[] = []): string[] {
  const out: string[] = [];
  for (const { path, text } of sources) {
    if (allowed.includes(path)) continue;
    text.split('\n').forEach((line, i) => {
      for (const [kind, re] of rules) if (re.test(line)) out.push(`${path}:${i + 1}: ${kind}`);
    });
  }
  return out;
}

const SOURCES = ROOTS.flatMap(files).map((path) => ({ path, text: readFileSync(path, 'utf8') }));

describe('admins are written by the owner only', () => {
  it('scans the app and script sources', () => {
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(SOURCES.some((s) => s.path === 'src/lib/cron/prune.ts')).toBe(true);
    expect(SOURCES.some((s) => s.path.startsWith('scripts/sql/'))).toBe(false);
  });

  it('no app code or script writes the admins table or turns on the admin change setting', () => {
    expect(scan(SOURCES, ADMINS_WRITE)).toEqual([]);
  });

  it('no app code or script sets or reads users.is_admin', () => {
    expect(scan(SOURCES, IS_ADMIN, [SCHEMA, ...TEMPORARY_ALLOW.isAdmin])).toEqual([]);
  });

  it('no app code or script reads ADMIN_GITHUB_IDS', () => {
    expect(scan(SOURCES, ENV_LIST, TEMPORARY_ALLOW.envList)).toEqual([]);
  });

  it('no exceptions are left', () => {
    expect(TEMPORARY_ALLOW).toEqual({ isAdmin: [], envList: [] });
  });

  it('the old env list is not named anywhere in the app or scripts, comments included', () => {
    const all = ROOTS.flatMap(everyFile).filter((path) => !path.includes('node_modules'));
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter((path) => readFileSync(path, 'utf8').includes('ADMIN_GITHUB_IDS'))).toEqual([]);
  });

  it('.env.example no longer offers the old env list, and lists the GitLab sign-in variables', () => {
    const example = readFileSync('.env.example', 'utf8');
    expect(example).not.toContain('ADMIN_GITHUB_IDS');
    expect(example).toMatch(/^AUTH_GITLAB_ID=$/m);
    expect(example).toMatch(/^AUTH_GITLAB_SECRET=$/m);
  });

  it('the rules catch the writes they are for, and leave reads and other tables alone', () => {
    const hits = (rules: [string, RegExp][], text: string) => scan([{ path: 'x.ts', text }], rules).length > 0;
    for (const s of [
      'await db.insert(admins).values(row);',
      'tx.update(admins).set({ note })',
      'await tx.delete( admins ).where(x)',
      'db.insert(schema.admins)',
      "import { admins as a } from '@/db/schema';",
      'sql`insert into admins (provider) values (1)`',
      'sql`INSERT INTO "public"."admins" VALUES (1)`',
      'sql`update "admins" set note = 1`',
      'sql`delete from only admins`',
      'sql`truncate table admins cascade`',
      'sql`truncate ${admins}`',
      'sql`insert into ${schema.admins} values (1)`',
      "sql`set local podu.allow_admin_change = 'on'`",
      "set_config('podu.allow_admin_change', 'on', true)",
    ])
      expect(hits(ADMINS_WRITE, s), s).toBe(true);
    for (const s of [
      'await db.select().from(admins).where(eq(admins.userId, id));',
      'notExists(db.select({ one: sql`1` }).from(admins))',
      'await db.insert(adminSessions).values(row);',
      'await tx.delete(adminSessions).where(eq(adminSessions.tokenHash, h));',
      'sql`delete from admin_sessions where token_hash = ${h}`',
      'sql`insert into admins_log values (1)`',
      "audience: 'admins'",
    ])
      expect(hits(ADMINS_WRITE, s), s).toBe(false);

    for (const s of ['const seen = { isAdmin: true };', 'select({ admin: users.isAdmin })', 'sql`update users set is_admin = true`', 'sql`insert into users (id, login, is_admin) values (1)`'])
      expect(hits(IS_ADMIN, s), s).toBe(true);
    for (const s of ['// users.is_admin is never read', 'const admin = isAdminSession(user);', 'where is_admin == x'])
      expect(hits(IS_ADMIN, s), s).toBe(false);

    for (const s of ['process.env.ADMIN_GITHUB_IDS', "env['ADMIN_GITHUB_IDS']", "readEnv('ADMIN_GITHUB_IDS')", 'const { ADMIN_GITHUB_IDS } = process.env;'])
      expect(hits(ENV_LIST, s), s).toBe(true);
    expect(hits(ENV_LIST, '// the old ADMIN_GITHUB_IDS list is gone')).toBe(false);
  });
});
