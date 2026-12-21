import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Bidi controls, zero-width characters, BOM and soft hyphens can't be seen in an editor or a diff, so they hide what
// code does (a bidi override can reorder how a line reads). App code, scripts and mail tests write them as \u escapes.
const INVISIBLE = /[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/u;
const SCOPE = ['src', 'scripts', 'tests/mail', 'tests/hygiene'];
const TEXT = /\.(ts|tsx|js|mjs|cjs|json|css|md)$/;

describe('invisible characters', () => {
  it('no raw bidi, zero-width, BOM or soft-hyphen characters in app code, scripts or mail tests', () => {
    const files = execFileSync('git', ['ls-files', '-z', '--', ...SCOPE], { encoding: 'utf8' })
      .split('\0')
      .filter((f) => TEXT.test(f));
    const hits: string[] = [];
    for (const path of files)
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((l, i) => {
          if (INVISIBLE.test(l)) hits.push(`${path}:${i + 1}`);
        });
    expect(hits).toEqual([]);
  });
});
