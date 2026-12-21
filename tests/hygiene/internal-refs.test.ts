import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PATTERNS, scanInternalRefs } from '../../scripts/lib/internal-refs.mjs';

/** Every finding in tracked files as `path:line: kind` (the patterns and skip rules live in the shared module). */
function findings(): string[] {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const out: string[] = [];
  for (const path of files) {
    for (const { line, kind } of scanInternalRefs(path, readFileSync(path, 'utf8')))
      out.push(line === 0 ? `${path}: ${kind}` : `${path}:${line}: ${kind}`);
  }
  return out;
}

describe('internal references', () => {
  it('no tracked file mentions internal decisions, documents, reviews or paths', () => {
    expect(findings()).toEqual([]);
  });

  it('the file-name check flags agent names', () => {
    expect(scanInternalRefs('tests/sentinel-notes.ts', '')).toEqual([{ line: 0, kind: 'agent name in the file name' }]);
    expect(scanInternalRefs('src/lib/format.ts', '')).toEqual([]);
  });

  it('the patterns flag internal references and leave ordinary code alone', () => {
    const hit = (s: string) => PATTERNS.some(([, re]) => re.test(s));
    for (const s of [
      '// (owner 2026-11-22): the name only',
      '/* spec P2 §4.7 */',
      '(plan Task 10)',
      'design r2 Claim.dc.html',
      'ledger decision 15',
      "it('SENTINEL: no axe violations')",
      'fix for review item M1',
      '(L1)',
      'see docs/superpowers/plans',
      'Brand colours (brand/tokens.json).',
      'Review fix 6.2: the backfill',
      'request-only (owner approves in Plan 3)',
      ' * deletes their own account (owner',
      ' * 2026-11-20). Same-origin JSON only.',
      'The curated list (spec 5.1).',
      '// Unchanged (owner): pods',
      'Last run of each cron job (Admin system health, plan "Ops visibility").',
      "host beyond the plan's CSP",
      ' * Podu Desk intake signature (contract 2026-11-22): hex',
      "it('has the spec indexes', async () => {",
      '/** */',
    ])
      expect(hit(s), s).toBe(true);
    for (const s of [
      'RFC 7208 §4.5',
      'https://vercel.com/docs/domains',
      "import { HOME } from '@/content/site/home/copy';",
      'const r2 = await mkReport(db, p.name);',
      'ledgerlive trezor',
      'await mkPod(owner);',
      "stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'",
      'looks like a reserved brand/',
      "new Date(`${day}T00:00:00Z`)",
      'const T0 = new Date();',
      "include: ['tests/**/*.test.ts'],",
      '"include": ["next-env.d.ts", "**/*.ts", "**/*.tsx"],',
      "'Your plan limits how many domains a project can have.',",
      'const spec = (job: string) => CRON_JOBS.find((j) => j.job === job)!;',
      '/** Pods scanned per run. */',
    ])
      expect(hit(s), s).toBe(false);
  });
});
