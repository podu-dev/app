import './ts-hooks.mts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { out: { type: 'string' } } });
if (!values.out) {
  console.error('Usage: npm run site:content -- --out <dir>');
  process.exit(1);
}

const { buildSiteContent } = await import('../src/content/site-export.ts');

const outDir = resolvePath(values.out);
mkdirSync(outDir, { recursive: true });
for (const [name, content] of buildSiteContent()) {
  writeFileSync(resolvePath(outDir, name), content);
  console.log(`Wrote ${name}`);
}
