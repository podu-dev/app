import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createTestDbAt } from '../helpers/db';

describe('the email lookups can use users_verified_email_uniq', () => {
  it('the link query plans an index scan when sequential scans are off', async () => {
    const at = await createTestDbAt(99);
    const c = at.client as PGlite;
    await c.exec('set enable_seqscan = off');
    const plan = await c.query<{ 'QUERY PLAN': string }>(
      `explain select id from users where email_verified = true and email ~ '^[!-?A-~]*@[!-?A-~]*$' and translate(email, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') = $1`,
      ['a@example.com'],
    );
    expect(plan.rows.map((r) => r['QUERY PLAN']).join('\n')).toContain('users_verified_email_uniq');
  });
});
