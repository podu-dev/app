/** reserved_names.category (migration 0010): the column, its check, and the backfill from reasons that are exactly a category word. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { asc, sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { reservedNames } from '@/db/schema';
import { buildOverrides, classifyName, type Overrides, type ReservedEntry } from '@/lib/pods/policy';
import { REASONS, type ReservedReason } from '@/lib/pods/reserved';

const MIGRATION = readFileSync('drizzle/0010_reserved_category.sql', 'utf8').split('--> statement-breakpoint');

describe('reserved_names.category (migration 0010)', () => {
  it('accepts a category on add rows only, and only a known one', async () => {
    const db = await createTestDb();
    await db.insert(reservedNames).values({ name: 'cat-ok', action: 'add', reason: 'Partner', category: 'brand' });
    await db.insert(reservedNames).values({ name: 'cat-none', action: 'add', reason: 'Partner' });
    await db.insert(reservedNames).values({ name: 'allow-none', action: 'allow', reason: 'Owner approved' });
    await expect(db.insert(reservedNames).values({ name: 'cat-bad', action: 'add', reason: 'x', category: 'weird' })).rejects.toThrow();
    await expect(db.insert(reservedNames).values({ name: 'allow-cat', action: 'allow', reason: 'x', category: 'brand' })).rejects.toThrow();
  });

  // The backfill keeps every verdict as the policy before migration 0010 gave it (the old buildOverrides:
  // an 'add' row's category was its reason only when the WHOLE reason was exactly a category word; anything else was
  // platform). So only exact category-word reasons get a category, and no reason is rewritten.
  const ROWS: [string, string, string][] = [
    ['a-brand', 'add', 'brand: Phishing magnet'],
    ['a-word', 'add', 'generic'],
    ['a-colon', 'add', 'trust:  Bank word: keep this  '],
    ['a-empty', 'add', 'country:'],
    ['a-free', 'add', 'Kept for a partner'],
    ['a-note', 'add', 'Note: brand'],
    ['a-allow', 'allow', 'brand: Owner approved'],
    ['a-gen-colon', 'add', 'generic: too common'],
    ['a-gen-pad', 'add', ' generic '],
    ['a-gen-case', 'add', 'Generic'],
    ['a-brand-word', 'add', 'brand'],
  ];

  async function migrated() {
    const db = await createTestDb();
    // Back to the shape before 0010, with rows as the old admin form wrote them, then run 0010 again.
    await db.execute(sql`alter table reserved_names drop constraint reserved_names_category_check`);
    await db.execute(sql`alter table reserved_names drop column category`);
    for (const [name, action, reason] of ROWS) await db.execute(sql`insert into reserved_names (name, action, reason) values (${name}, ${action}, ${reason})`);
    for (const stmt of MIGRATION) await db.execute(sql.raw(stmt));
    return db.select().from(reservedNames).orderBy(asc(reservedNames.name));
  }

  it('backfills a category only where the whole reason is exactly a category word, and keeps every reason', async () => {
    const out = (await migrated()).map((r) => ({ name: r.name, category: r.category, reason: r.reason }));
    expect(out).toEqual([
      { name: 'a-allow', category: null, reason: 'brand: Owner approved' },
      { name: 'a-brand', category: null, reason: 'brand: Phishing magnet' },
      { name: 'a-brand-word', category: 'brand', reason: 'brand' },
      { name: 'a-colon', category: null, reason: 'trust:  Bank word: keep this  ' },
      { name: 'a-empty', category: null, reason: 'country:' },
      { name: 'a-free', category: null, reason: 'Kept for a partner' },
      { name: 'a-gen-case', category: null, reason: 'Generic' },
      { name: 'a-gen-colon', category: null, reason: 'generic: too common' },
      { name: 'a-gen-pad', category: null, reason: ' generic ' },
      { name: 'a-note', category: null, reason: 'Note: brand' },
      { name: 'a-word', category: 'generic', reason: 'generic' },
    ]);
  });

  it('every name gets the same verdict after the backfill as the base policy gave it before', async () => {
    const after = buildOverrides(await migrated());
    const before = baseOverrides(ROWS.map(([name, action, reason]) => ({ name, action, reason })));
    for (const [name] of ROWS) expect(classifyName(name, after), name).toEqual(classifyName(name, before));
    // The check has teeth: an exact 'generic' row is request-only, 'generic: too common' stays blocked.
    expect(classifyName('a-word', after).kind).toBe('request');
    expect(classifyName('a-gen-colon', after).kind).toBe('blocked');
    expect(classifyName('a-allow', after).kind).toBe('ok');
  });
});

/** buildOverrides as it was before migration 0010 (the category read from the whole reason), the oracle for the backfill. */
function baseOverrides(rows: { name: string; action?: string; reason: string; match?: string }[]): Overrides {
  const adds = new Map<string, ReservedEntry>();
  const allows = new Set<string>();
  for (const r of rows) {
    if (r.action === 'allow') {
      allows.add(r.name);
      continue;
    }
    const reason = (REASONS as readonly string[]).includes(r.reason) ? (r.reason as ReservedReason) : 'platform';
    const match = r.match === 'exact' || r.match === 'substring' ? r.match : 'token';
    adds.set(r.name, { reason, match });
  }
  return { adds, allows };
}
