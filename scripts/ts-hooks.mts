import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = new URL('../src/', import.meta.url);
const HAS_EXT = /\.[cm]?[jt]sx?$/;

function withTs(url: URL): string {
  const file = fileURLToPath(url);
  if (existsSync(`${file}.ts`)) return pathToFileURL(`${file}.ts`).href;
  if (existsSync(`${file}/index.ts`)) return pathToFileURL(`${file}/index.ts`).href;
  return url.href;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    let target = specifier;
    if (specifier.startsWith('@/')) {
      const url = new URL(specifier.slice(2), SRC);
      target = HAS_EXT.test(specifier) ? url.href : withTs(url);
    } else if (specifier.startsWith('.') && !HAS_EXT.test(specifier) && context.parentURL?.endsWith('.ts')) {
      target = withTs(new URL(specifier, context.parentURL));
    }
    const result = nextResolve(target, context);
    return result.url.endsWith('.ts') ? { ...result, format: 'module-typescript' } : result;
  },
});
