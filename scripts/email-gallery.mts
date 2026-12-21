/**
 * Builds a review gallery for rendered mail previews:
 *   npm run email:gallery -- --dir <dir>
 * Reads every `*.html` preview in <dir> (with its `.txt`, subject on the first line), takes full-page screenshots
 * with Playwright's Chromium into `<dir>/shots/<name>-{600,375}-{light,dark}.png`, and writes `<dir>/index.html`
 * listing each mail: name, subject, links to the HTML and text, and the four screenshots.
 *
 * Dark: the page is told `prefers-color-scheme: dark` and Chromium's automatic dark mode is switched on
 * (`--blink-settings=forceDarkModeEnabled=true`), which recolours a light page the way Gmail and Apple Mail invert a
 * mail that has no dark styles. (`--force-dark-mode` and `--enable-features=WebContentsForcedDarkMode` leave the render
 * unchanged in headless Chromium.)
 *
 * Playwright is not a dependency of this app: the script imports `playwright` if it resolves, else the package at
 * PLAYWRIGHT_MODULE (a path to an installed `playwright` package folder). The logo loads from the live site.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

type Page = {
  goto(url: string, opts?: { waitUntil?: 'load' | 'networkidle' }): Promise<unknown>;
  screenshot(opts: { path: string; fullPage: boolean }): Promise<unknown>;
  close(): Promise<void>;
};
type Context = { newPage(): Promise<Page>; close(): Promise<void> };
type Browser = {
  newContext(opts: { viewport: { width: number; height: number }; colorScheme: 'light' | 'dark'; deviceScaleFactor: number }): Promise<Context>;
  close(): Promise<void>;
};
type Chromium = { launch(opts: { args: string[] }): Promise<Browser> };

const WIDTHS = [600, 375] as const;
const MODES = { light: [], dark: ['--blink-settings=forceDarkModeEnabled=true'] } as const satisfies Record<string, readonly string[]>;
type Mode = keyof typeof MODES;

const { values } = parseArgs({ options: { dir: { type: 'string' } } });
if (!values.dir) {
  process.stderr.write('Usage: npm run email:gallery -- --dir <dir>\n');
  process.exit(1);
}
const dir = resolve(values.dir);
const shots = join(dir, 'shots');

async function loadChromium(): Promise<Chromium> {
  const from = process.env.PLAYWRIGHT_MODULE;
  const spec = from ? pathToFileURL(join(resolve(from), 'index.mjs')).href : 'playwright';
  try {
    return ((await import(spec)) as { chromium: Chromium }).chromium;
  } catch (err) {
    throw new Error(`Playwright could not be loaded from ${spec}. Set PLAYWRIGHT_MODULE to an installed playwright package folder.`, {
      cause: err,
    });
  }
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);
const shotName = (name: string, width: number, mode: Mode) => `${name}-${width}-${mode}.png`;

const names = readdirSync(dir)
  .filter((f) => f.endsWith('.html') && f !== 'index.html')
  .map((f) => f.slice(0, -'.html'.length))
  .sort();
if (names.length === 0) throw new Error(`No .html previews in ${dir}`);

const subjectOf = (name: string) => {
  const txt = join(dir, `${name}.txt`);
  return existsSync(txt) ? readFileSync(txt, 'utf8').split('\n')[0] : '';
};

mkdirSync(shots, { recursive: true });
const chromium = await loadChromium();
for (const mode of Object.keys(MODES) as Mode[]) {
  const browser = await chromium.launch({ args: [...MODES[mode]] });
  try {
    for (const width of WIDTHS) {
      const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: mode, deviceScaleFactor: 1 });
      const page = await context.newPage();
      for (const name of names) {
        await page.goto(pathToFileURL(join(dir, `${name}.html`)).href, { waitUntil: 'networkidle' });
        await page.screenshot({ path: join(shots, shotName(name, width, mode)), fullPage: true });
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

const rows = names
  .map((name) => {
    const thumbs = WIDTHS.flatMap((w) => (Object.keys(MODES) as Mode[]).map((m) => [w, m] as const))
      .map(([w, m]) => {
        const src = `shots/${shotName(name, w, m)}`;
        return `<a href="${esc(src)}"><img src="${esc(src)}" alt="${esc(`${name}, ${w}px, ${m}`)}" loading="lazy" width="${w === 600 ? 150 : 94}"><span>${w} ${m}</span></a>`;
      })
      .join('');
    const txt = existsSync(join(dir, `${name}.txt`)) ? ` · <a href="${esc(name)}.txt">text</a>` : '';
    return `<tr><td><code>${esc(name)}</code><br><a href="${esc(name)}.html">html</a>${txt}</td><td>${esc(subjectOf(name))}</td><td class="shots">${thumbs}</td></tr>`;
  })
  .join('\n');

const index = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Podu email templates</title>
<style>
body { font: 15px/1.5 system-ui, sans-serif; margin: 24px; color: #0F1B16; background: #F6F8F4; }
table { border-collapse: collapse; width: 100%; background: #fff; }
th, td { border: 1px solid #DCE3DC; padding: 8px; text-align: left; vertical-align: top; }
.shots a { display: inline-block; margin: 0 8px 8px 0; text-align: center; font-size: 12px; color: #55635B; vertical-align: top; }
.shots img { display: block; border: 1px solid #DCE3DC; max-height: 260px; object-fit: cover; object-position: top; }
</style>
</head>
<body>
<h1>Podu email templates</h1>
<p>${names.length} mails. Screenshots: full page at 600 px and 375 px wide, light and dark (Chromium automatic dark mode with prefers-color-scheme: dark, close to how Gmail and Apple Mail invert a light mail).</p>
<table>
<thead><tr><th>Name</th><th>Subject</th><th>Screenshots</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</body>
</html>
`;
writeFileSync(join(dir, 'index.html'), index);
process.stdout.write(`Wrote index.html and ${names.length * WIDTHS.length * Object.keys(MODES).length} screenshots to ${dir}\n`);
