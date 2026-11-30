import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const DIRS = ['src', 'scripts'];
const FILES = ['SECURITY.md'];
const PATTERNS: readonly RegExp[] = [/podu-dev\/register/, /public register/i];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function hits(): string[] {
  const files = [...DIRS.flatMap((d) => walk(join(ROOT, d))), ...FILES.map((f) => join(ROOT, f))];
  return files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, i) => (PATTERNS.some((p) => p.test(line)) ? [`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`] : [])),
  );
}

describe('no public register', () => {
  it('nothing in src/, scripts/, or SECURITY.md links to podu-dev/register or says "public register"', () => {
    expect(hits()).toEqual([]);
  });

  it('scans the files it should', () => {
    const scanned = DIRS.flatMap((d) => walk(join(ROOT, d))).map((f) => relative(ROOT, f));
    expect(scanned).toContain(join('src', 'content', 'policies', 'privacy.ts'));
    expect(scanned).toContain(join('scripts', 'site-content.mts'));
  });
});
