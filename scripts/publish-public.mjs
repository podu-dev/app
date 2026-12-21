/**
 * Makes the public copy of this repository: the tracked files at HEAD, minus the excluded paths below, checked by a
 * secret scan and the internal-references scan. The first publish is a new git repository with one commit and no
 * history; every later publish adds one commit on top of the public repository's own history.
 *
 *   npm run publish:public -- --out <dir>                                   first publish: writes the copy, prints the push command
 *   npm run publish:public -- --out <dir> --push <git-url>                  first publish and push (refused if the remote has commits)
 *   npm run publish:public -- --out <dir> --update <git-url> [--push <same git-url>]
 *                                                                           clones the public repository, replaces its tree, commits
 *   options: --branch <name>  the remote branch (default main)
 *
 * Pushes are never forced.
 *
 * Run it from a clean working tree, so the copy is exactly a commit. <dir> must be new or empty and outside the
 * repository. Any finding stops the script before anything is written (exit 1). Plain Node 22+, no dependencies.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { scanInternalRefs } from './lib/internal-refs.mjs';
import { isBinary, preview, scanSecrets, secretFileName } from './lib/secret-scan.mjs';

/**
 * Paths left out of the public copy, each with the reason. A path is excluded when any rule matches it.
 * Lines that name internal folders carry the marker the internal-references scan accepts.
 */
const EXCLUDE = [
  { why: 'internal design notes, plans and specs', test: (p) => p.startsWith('docs/') }, // internal-refs: exclude list
  { why: 'local working notes of the editor tooling', test: (p) => hasDir(p, '.superpowers') }, // internal-refs: exclude list
  { why: 'local assistant settings', test: (p) => hasDir(p, '.claude') }, // internal-refs: exclude list
  { why: 'background job briefs and logs', test: (p) => hasDir(p, 'bg-tasks') }, // internal-refs: exclude list
  { why: 'env files and templates: configuration is documented where the source reads it', test: (p) => base(p).startsWith('.env') },
  { why: 'machine-local files (.local, .env.local and similar)', test: (p) => base(p).includes('.local') },
  { why: 'TypeScript build cache', test: (p) => p.endsWith('.tsbuildinfo') },
  { why: 'Vercel project link (project and team ids)', test: (p) => hasDir(p, '.vercel') },
];

/**
 * Accepted findings, each an exact match in one file with the reason. Keep this list short: fix the source first.
 * Matches are written in two parts so this file does not trip the scan itself.
 * @type {{ path: string, match: string, why: string }[]}
 */
const ALLOW = [
  {
    path: 'tests/origins.test.ts',
    match: 'https://u:p' + '@www.podu.dev',
    why: 'test input: an origin with user info on the real host must be refused; "u:p" is not a credential',
  },
];

const PUBLIC_URL_EXAMPLE = 'https://github.com/podu-dev/app.git';
const AUTHOR = { name: 'podu-bot', email: 'hello@podu.dev' };
const MESSAGE = 'Podu app source';
const UPDATE_MESSAGE = 'Podu app source update';

const base = (p) => p.split('/').pop() ?? p;
const hasDir = (p, dir) => p.split('/').slice(0, -1).includes(dir);

/** Hides the user info (a password or token) of any URL in a message, so a remote URL never prints a credential. */
const redact = (text) => String(text).replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@');

function fail(message) {
  console.error(`publish-public: ${redact(message)}`);
  process.exit(1);
}

function git(args, cwd, extraEnv = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The nearest existing ancestor, resolved through symlinks, so "outside the repo" can't be dodged by a link. */
function realish(path) {
  let p = path;
  const rest = [];
  while (!existsSync(p)) {
    rest.unshift(base(p));
    p = dirname(p);
  }
  return join(realpathSync(p), ...rest);
}

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    push: { type: 'string' },
    update: { type: 'string' },
    branch: { type: 'string', default: 'main' },
  },
});
if (!values.out) fail('usage: node scripts/publish-public.mjs --out <dir> [--update <git-url>] [--push <git-url>] [--branch main]');
if (!/^[\w./-]+$/.test(values.branch) || values.branch.startsWith('-')) fail(`invalid branch name: ${values.branch}`);
for (const flag of ['push', 'update'])
  if (values[flag] !== undefined && (values[flag] === '' || values[flag].startsWith('-'))) fail(`--${flag} needs a git URL`);
if (values.update !== undefined && values.push !== undefined && values.push !== values.update)
  fail('--push must name the same URL as --update');

let root;
try {
  root = git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
} catch {
  fail('run this inside the git repository to publish');
}
root = realpathSync(root);

const out = realish(resolve(values.out));
const rel = relative(root, out);
if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) fail(`--out must be outside the repository: ${out}`);
if (existsSync(out)) {
  if (!statSync(out).isDirectory()) fail(`--out exists and is not a directory: ${out}`);
  if (readdirSync(out).length > 0) fail(`--out must be a new or empty directory: ${out}`);
}

const dirty = git(['status', '--porcelain'], root);
if (dirty.trim() !== '') fail('the working tree has changes; commit or stash them so the copy is exactly a commit');
const sourceCommit = git(['rev-parse', 'HEAD'], root).trim();

/** Tracked files as { path, mode } from the index, which equals HEAD on a clean tree. */
const tracked = git(['ls-files', '-s', '-z'], root)
  .split('\0')
  .filter(Boolean)
  .map((entry) => {
    const [meta, path] = entry.split('\t');
    return { path, mode: meta.split(' ')[0] };
  });

const files = [];
const excluded = [];
for (const f of tracked) {
  const rule = EXCLUDE.find((r) => r.test(f.path));
  if (rule) excluded.push({ path: f.path, why: rule.why });
  else files.push(f);
}

const findings = [];
const binaries = [];
const allowed = (path, match) => ALLOW.some((a) => a.path === path && a.match === match);
for (const f of files) {
  if (f.mode === '160000') {
    findings.push(`${f.path}:0 submodule (not supported)`);
    continue;
  }
  const nameKind = secretFileName(f.path);
  if (nameKind) findings.push(`${f.path}:0 ${nameKind}`);
  if (f.mode === '120000') continue;
  const buf = readFileSync(join(root, f.path));
  if (isBinary(f.path, buf)) {
    binaries.push(`${f.path}  ${f.path.includes('.') ? f.path.split('.').pop() : 'binary'}  ${buf.length} bytes`);
    continue;
  }
  const text = buf.toString('utf8');
  for (const s of scanSecrets(f.path, text)) {
    if (!allowed(f.path, s.match)) findings.push(`${f.path}:${s.line} ${s.kind} ${preview(s.match)}`);
  }
  for (const r of scanInternalRefs(f.path, text)) findings.push(`${f.path}:${r.line} internal reference: ${r.kind}`);
}

console.log(`Source commit ${sourceCommit} (shown here only; not part of the public copy)`);
console.log(`${files.length} files to publish, ${excluded.length} excluded`);
for (const e of excluded) console.log(`  excluded  ${e.path}  (${e.why})`);
if (binaries.length > 0) {
  console.log('Binary files, checked by name only:');
  for (const b of binaries) console.log(`  ${b}`);
}

if (findings.length > 0) {
  console.error(`\nThe scan found ${findings.length} problem(s); nothing was written:`);
  for (const f of findings) console.error(`  ${f}`);
  process.exit(1);
}

const env = {
  GIT_AUTHOR_NAME: AUTHOR.name,
  GIT_AUTHOR_EMAIL: AUTHOR.email,
  GIT_COMMITTER_NAME: AUTHOR.name,
  GIT_COMMITTER_EMAIL: AUTHOR.email,
};
// No templates and no hooks, so nothing from the machine's git setup changes the commit.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false'];

if (values.update === undefined && values.push !== undefined) {
  let heads;
  try {
    heads = git(['ls-remote', '--heads', values.push], root);
  } catch (e) {
    fail(`could not read the remote ${values.push}: ${e.stderr || e.message}`);
  }
  if (heads.trim() !== '') fail('the remote already has commits; publish an update with --update <git-url> --push <git-url>');
}

if (values.update !== undefined) {
  try {
    git(['clone', '-q', '--template=', '--depth', '1', '--branch', values.branch, values.update, out], root);
  } catch (e) {
    fail(`could not clone ${values.update} (${values.branch}): ${e.stderr || e.message}`);
  }
  for (const entry of readdirSync(out)) if (entry !== '.git') rmSync(join(out, entry), { recursive: true, force: true });
} else {
  mkdirSync(out, { recursive: true });
  git(['init', '-q', '--template=', '-b', 'main'], out, env);
}

let bytes = 0;
for (const f of files) {
  const from = join(root, f.path);
  const to = join(out, f.path);
  mkdirSync(dirname(to), { recursive: true });
  if (f.mode === '120000') {
    symlinkSync(readlinkSync(from), to);
    continue;
  }
  copyFileSync(from, to);
  chmodSync(to, f.mode === '100755' ? 0o755 : 0o644);
  bytes += statSync(to).size;
}

git(['config', 'user.name', AUTHOR.name], out);
git(['config', 'user.email', AUTHOR.email], out);
git(['add', '-A', '-f'], out, env);
const committed = git(['ls-files'], out).split('\n').filter(Boolean).length;
if (committed !== files.length) fail(`the staged tree has ${committed} files, expected ${files.length}`);

const remote = values.update ?? values.push;
const pushCommand = (url) => (values.update !== undefined ? `push ${url} HEAD:${values.branch}` : `push ${url} main:${values.branch}`);

if (values.update !== undefined) {
  if (git(['status', '--porcelain'], out).trim() === '') {
    console.log(`\nNo changes since the public ${values.branch} branch; no commit made and nothing pushed.`);
    process.exit(0);
  }
  git([...NO_HOOKS, 'commit', '-q', '--no-verify', '-m', UPDATE_MESSAGE], out, env);
  console.log(`\nChanges against the public ${values.branch} branch:`);
  console.log(git(['diff', '--stat', 'HEAD~1', 'HEAD'], out).trimEnd());
} else {
  git([...NO_HOOKS, 'commit', '-q', '--no-verify', '-m', MESSAGE], out, env);
}
const newCommit = git(['rev-parse', 'HEAD'], out).trim();
const message = values.update !== undefined ? UPDATE_MESSAGE : MESSAGE;

console.log(`\nWrote ${files.length} files (${bytes} bytes) to ${out}`);
console.log(`New commit ${newCommit} "${message}" by ${AUTHOR.name} <${AUTHOR.email}>`);

if (values.push === undefined) {
  console.log('\nNot pushed. To push this copy, run:');
  console.log(redact(`  git -C ${out} ${pushCommand(remote ?? PUBLIC_URL_EXAMPLE)}`));
  process.exit(0);
}

console.log(redact(`\nPushing to ${values.push} (${values.branch})`));
const ref = values.update !== undefined ? 'HEAD' : 'main';
const pushed = spawnSync('git', ['push', values.push, `${ref}:refs/heads/${values.branch}`], { cwd: out, stdio: 'inherit' });
if (pushed.status !== 0) {
  fail(
    'the push failed. This script never force-pushes; if the remote moved since the clone, run --update again ' +
      'into a new --out.',
  );
}
console.log('Pushed.');
