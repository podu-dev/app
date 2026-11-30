import './ts-hooks.mts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { out: { type: 'string' } } });
if (!values.out) {
  process.stderr.write('Usage: npm run email:previews -- --out <dir>\n');
  process.exit(1);
}
const out = resolve(values.out);

const { renderAppPreviews, previewFiles } = await import('./lib/email-previews.ts');

mkdirSync(out, { recursive: true });
let count = 0;
for (const preview of renderAppPreviews()) {
  for (const [file, content] of previewFiles(preview)) {
    writeFileSync(join(out, file), content);
    count += 1;
  }
}
process.stdout.write(`Wrote ${count} files to ${out}\n`);
