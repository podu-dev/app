/**
 * Writes the security policy as SECURITY.md (the copy checked in at the app root comes from here).
 *   npm run security:md              writes ./SECURITY.md
 *   npm run security:md -- --out <dir>
 * Runs on plain Node; ./ts-hooks.mts lets it load the policy files.
 */
import './ts-hooks.mts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { out: { type: 'string', default: '.' } } });

const { security } = await import('../src/content/policies/index.ts');
const { toMarkdown } = await import('../src/content/policies/markdown.ts');

const outDir = resolvePath(values.out);
mkdirSync(outDir, { recursive: true });
writeFileSync(resolvePath(outDir, 'SECURITY.md'), toMarkdown(security));
console.log('Wrote SECURITY.md');
