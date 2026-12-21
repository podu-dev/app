import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Podu has no public GitHub register: pods are public through Look up on www.podu.dev and in DNS. This guard fails
 * when a link to the old register repo or the words "public register" come back into the app's code or text.
 */
const ROOT = process.cwd();
const DIRS = ['src', 'scripts'];
const FILES = ['SECURITY.md', '.env.example'];
const PATTERNS: readonly RegExp[] = [/podu-dev\/register/, /public register/i];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Every `file:line: text` in the scanned files that matches one of the patterns. */
function hits(): string[] {
  const files = [...DIRS.flatMap((d) => walk(join(ROOT, d))), ...FILES.map((f) => join(ROOT, f))];
  return files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, i) => (PATTERNS.some((p) => p.test(line)) ? [`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`] : [])),
  );
}

describe('no public register', () => {
  it('nothing in src/, scripts/, SECURITY.md or .env.example links to podu-dev/register or says "public register"', () => {
    expect(hits()).toEqual([]);
  });

  it('scans the files it should', () => {
    const scanned = DIRS.flatMap((d) => walk(join(ROOT, d))).map((f) => relative(ROOT, f));
    expect(scanned).toContain(join('src', 'content', 'policies', 'privacy.ts'));
    expect(scanned).toContain(join('scripts', 'site-content.mts'));
  });
});
