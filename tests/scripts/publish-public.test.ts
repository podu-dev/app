import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * The publish script runs as a child process against throwaway git repositories in the temp folder. It is never
 * given --push here, so nothing leaves the machine.
 */
const SCRIPT = resolve('scripts/publish-public.mjs');
const temps: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** A path in the temp folder that does not exist yet. */
const freshOut = () => join(tempDir('publish-out-'), 'copy');

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  });

function writeFiles(root: string, files: Record<string, string | Buffer>) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
}

/** A committed repository with these files and a clean working tree. */
function repo(files: Record<string, string | Buffer>): string {
  const root = tempDir('publish-fx-');
  git(root, 'init', '-q', '-b', 'main');
  writeFiles(root, files);
  git(root, 'add', '-A', '-f');
  git(root, 'commit', '-q', '-m', 'fixture');
  return root;
}

function publish(cwd: string, ...args: string[]) {
  return publishWithEnv(cwd, {}, ...args);
}

function publishWithEnv(cwd: string, env: Record<string, string>, ...args: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr };
}

const BASE = {
  'package.json': '{ "name": "fixture", "version": "1.2.3" }\n',
  'src/index.ts': "export const site = 'https://www.podu.dev';\nexport const mail = 'hello@podu.dev';\n",
  'tests/ip.test.ts': "const blocked = ['10.0.0.1', '192.168.1.1', '169.254.1.1'];\nconst sample = '8.8.8.8';\n",
};

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

describe('publish-public: a clean repository', () => {
  const internal = ['docs', '.superpowers', '.claude', 'bg-tasks'];
  const root = repo({
    ...BASE,
    'scripts/run.sh': '#!/bin/sh\necho ok\n',
    'public/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]),
    ...Object.fromEntries(internal.map((d) => [`${d}/notes.md`, 'internal\n'])),
    '.env.example': 'DATABASE_URL=\n',
    '.env.local': 'AUTH_SECRET=\n',
    'notes.local.md': 'mine\n',
    'tsconfig.tsbuildinfo': '{}\n',
    '.vercel/project.json': '{}\n',
  });
  chmodSync(join(root, 'scripts/run.sh'), 0o755);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'exec bit');
  const out = freshOut();
  const r = publish(root, '--out', out);

  it('exits 0 and reports the counts', () => {
    expect(r.status, r.all).toBe(0);
    expect(r.stdout).toMatch(/Wrote 5 files \(\d+ bytes\)/);
    expect(r.stdout).toContain('public/logo.png  png  8 bytes');
  });

  it('writes one commit by podu-bot with a plain message and no source hash', () => {
    expect(git(out, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
    const log = git(out, 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%B').trim();
    expect(log).toBe('podu-bot <hello@podu.dev>|podu-bot <hello@podu.dev>|Podu app source');
    expect(git(out, 'branch', '--show-current').trim()).toBe('main');
  });

  it('publishes the source and tests and leaves out internal files, env files and local files', () => {
    const published = git(out, 'ls-files').trim().split('\n').sort();
    expect(published).toEqual(['package.json', 'public/logo.png', 'scripts/run.sh', 'src/index.ts', 'tests/ip.test.ts']);
    for (const gone of [...internal, '.env.example', '.env.local', 'notes.local.md', 'tsconfig.tsbuildinfo', '.vercel'])
      expect(existsSync(join(out, gone)), gone).toBe(false);
    expect(statSync(join(out, 'scripts/run.sh')).mode & 0o111).not.toBe(0);
  });

  it('does not push without --push: no remote, and it prints the command instead', () => {
    expect(git(out, 'remote').trim()).toBe('');
    expect(r.stdout).toContain('Not pushed.');
    expect(r.stdout).toContain(`git -C ${out} push https://github.com/podu-dev/app.git main:main`);
  });
});

/** Secret-looking samples, assembled at run time so this file holds none of them whole. */
const k = (...parts: string[]) => parts.join('');
/** [kind, line, the whole match, a part that must not be shown either] */
const SECRETS: Array<[kind: string, line: string, match: string, hidden?: string]> = [
  ['private key', k('-----BEGIN ', 'RSA PRIVATE KEY-----'), k('-----BEGIN ', 'RSA PRIVATE KEY-----')],
  ['GitHub token', `token = '${k('gh', 'p_', 'A1b2C3d4'.repeat(5))}'`, k('gh', 'p_', 'A1b2C3d4'.repeat(5))],
  ['GitHub token', `pat: ${k('github', '_pat_', '11ABCDEF0', 'x'.repeat(30))}`, k('github', '_pat_', '11ABCDEF0', 'x'.repeat(30))],
  ['API key (sk-)', `const openai = "${k('s', 'k-', 'Ab3dEf6hIj9kLm2nOp5q')}";`, k('s', 'k-', 'Ab3dEf6hIj9kLm2nOp5q')],
  ['AWS access key', `aws ${k('AK', 'IA', 'ABCDEFGH12345678')}`, k('AK', 'IA', 'ABCDEFGH12345678')],
  ['Slack token', `slack ${k('xo', 'xb-', '1234567890-abcdefghij')}`, k('xo', 'xb-', '1234567890-abcdefghij')],
  ['Google API key', `maps ${k('AI', 'za', 'Sy', 'B'.repeat(33))}`, k('AI', 'za', 'Sy', 'B'.repeat(33))],
  ['JWT', `bearer ${k('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.sig123')}`, k('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.sig123'), k('ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0')],
  ['URL with credentials', `fetch('${k('https://admin:', 'hunter2pass', '@', 'corp.podu-internal.io')}/x')`, k('https://admin:', 'hunter2pass', '@', 'corp.podu-internal.io'), 'hunter2pass'],
  ['database URL with password', k('url = "postgres', 'ql://app:', 'Sup3rS3cret', '@db.supabase.co:5432/postgres"'), k('postgres', 'ql://app:', 'Sup3rS3cret', '@db.supabase.co:5432/postgres'), 'Sup3rS3cret'],
  ['database URL with password', k('url = "lib', 'sql://u:', 'tursoPw99', '@db.turso.io"'), k('lib', 'sql://u:', 'tursoPw99', '@db.turso.io'), 'tursoPw99'],
  ['high-entropy secret', `const apiSecret = '${k('Zx9Qw3Er7T', 'y1Ui5Op8As2Df4Gh6Jk0Lm')}';`, k('Zx9Qw3Er7T', 'y1Ui5Op8As2Df4Gh6Jk0Lm')],
  ['high-entropy secret', `SESSION_SECRET=${k('a3f9c27e', '41b8d06f', '5e1a9c3b', '72d4f80e')}`, k('a3f9c27e', '41b8d06f', '5e1a9c3b', '72d4f80e')],
  ['public IPv4', `const origin = '${[93, 184, 216, 34].join('.')}';`, [93, 184, 216, 34].join('.')],
  ['reserved IPv4 outside tests', `const db = '${[10, 1, 2, 3].join('.')}:5432';`, [10, 1, 2, 3].join('.')],
  ['email address', `// ask ${k('jane.doe', '@', 'gmail.com')}`, k('jane.doe', '@', 'gmail.com')],
];

describe('publish-public: the secret scan stops on any finding', () => {
  it.each(SECRETS.map(([kind, line, match, hidden], i) => ({ i, kind, line, match, hidden })))('$kind ($i)', ({ kind, line, match, hidden }) => {
    const root = repo({ ...BASE, 'src/leak.ts': `export {};\n${line}\n` });
    const out = freshOut();
    const r = publish(root, '--out', out);
    expect(r.status, r.all).toBe(1);
    expect(r.stderr).toContain(`src/leak.ts:2 ${kind} ${match.slice(0, 4)}…`);
    expect(r.all).not.toContain(match);
    if (hidden) expect(r.all).not.toContain(hidden);
    expect(existsSync(out)).toBe(false);
  });

  it('flags key files by name and lists binary files by type and size', () => {
    const root = repo({ ...BASE, 'deploy/server.pem': 'x\n', 'fonts/a.woff2': Buffer.from([0, 1, 2]) });
    const r = publish(root, '--out', freshOut());
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('deploy/server.pem:0 key file');
    expect(r.stdout).toContain('fonts/a.woff2  woff2  3 bytes');
  });

  it('allows documentation ranges, loopback, public resolver samples, reserved ranges in tests and example emails', () => {
    const root = repo({
      ...BASE,
      'src/ok.ts': [
        "const doc = ['192.0.2.1', '198.51.100.7', '203.0.113.9', '127.0.0.1', '0.0.0.0', '1.1.1.1'];",
        "const nets = ['10.0.0.0/8', '172.16.0.0/12'];",
        "const people = ['alice@example.com', 'abuse@podu.dev', 'noreply@github.com', '1+bot@users.noreply.github.com'];",
        "const db = 'postgres://user:pw@db.example.test/app';",
        'const tpl = `postgres://${user}:${password}@${host}`;',
        "const ver = 'next@15.5.29';",
      ].join('\n'),
    });
    const r = publish(root, '--out', freshOut());
    expect(r.status, r.all).toBe(0);
  });

  it('stops on internal references in published files', () => {
    const root = repo({ ...BASE, 'src/note.ts': `// see ${k('do', 'cs/', 'plans')}\n` });
    const r = publish(root, '--out', freshOut());
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('src/note.ts:1 internal reference: internal path');
  });
});

describe('publish-public: refusals', () => {
  it('refuses a working tree with changes', () => {
    const root = repo(BASE);
    writeFileSync(join(root, 'src/index.ts'), 'export {};\n');
    const r = publish(root, '--out', freshOut());
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('the working tree has changes');
  });

  it('refuses an untracked file', () => {
    const root = repo(BASE);
    writeFileSync(join(root, 'stray.txt'), 'x\n');
    expect(publish(root, '--out', freshOut()).status).toBe(1);
  });

  it('refuses an --out that is not empty', () => {
    const root = repo(BASE);
    const out = freshOut();
    mkdirSync(out);
    writeFileSync(join(out, 'keep.txt'), 'x\n');
    const r = publish(root, '--out', out);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('must be a new or empty directory');
    expect(readdirSync(out)).toEqual(['keep.txt']);
  });

  it('accepts an empty --out directory', () => {
    const out = freshOut();
    mkdirSync(out);
    expect(publish(repo(BASE), '--out', out).status).toBe(0);
  });

  it('refuses an --out inside the repository', () => {
    const root = repo(BASE);
    const r = publish(root, '--out', join(root, 'public-copy'));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('must be outside the repository');
  });

  it('never prints a password or token given in a remote URL, even when git fails', () => {
    // GIT_ALLOW_PROTOCOL=file makes git refuse https at once, so nothing leaves the machine.
    const token = k('FAKE', 'tok3n', 'Zx9Qw3Er7Ty1Ui5Op8');
    const url = `https://x-access-token:${token}@github.com/podu-dev/app.git`;
    const env = { GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' };
    for (const args of [['--push', url], ['--update', url], ['--update', url, '--push', url]]) {
      const r = publishWithEnv(repo(BASE), env, '--out', freshOut(), ...args);
      expect(r.status, args[0]).toBe(1);
      expect(r.all, args.join(' ')).not.toContain(token);
      expect(r.all).toContain('https://***@github.com/podu-dev/app.git');
    }
  });

  it('refuses to run without --out', () => {
    const r = publish(repo(BASE));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('usage:');
  });
});

describe('publish-public: this repository', () => {
  it('passes the scan as it stands (tracked and new files, with local changes)', () => {
    const src = process.cwd();
    const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: src, encoding: 'utf8' });
    const root = tempDir('publish-self-');
    git(root, 'init', '-q', '-b', 'main');
    for (const path of new Set(listed.split('\0').filter(Boolean))) {
      if (!existsSync(join(src, path))) continue;
      mkdirSync(dirname(join(root, path)), { recursive: true });
      copyFileSync(join(src, path), join(root, path));
      chmodSync(join(root, path), statSync(join(src, path)).mode);
    }
    git(root, 'add', '-A', '-f');
    git(root, 'commit', '-q', '-m', 'snapshot');
    const out = freshOut();
    const r = publish(root, '--out', out);
    expect(r.status, r.all).toBe(0);
    expect(existsSync(join(out, 'README.md'))).toBe(true);
    expect(existsSync(join(out, 'LICENSE'))).toBe(true);
    expect(existsSync(join(out, '.env.example'))).toBe(false);
  }, 60000);
});

describe('publish-public: fresh publish, then updates on top of the public history (local bare remote)', () => {
  const bare = join(tempDir('publish-remote-'), 'public.git');
  mkdirSync(bare);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  const url = `file://${bare}`;
  const root = repo({ ...BASE, 'src/gone.ts': 'export const gone = 1;\n' });
  const count = () => git(bare, 'rev-list', '--count', 'main').trim();
  const tree = () => git(bare, 'ls-tree', '-r', '--name-only', 'main').trim().split('\n').sort();

  it('a fresh publish pushes one commit to an empty remote', () => {
    const r = publish(root, '--out', freshOut(), '--push', url);
    expect(r.status, r.all).toBe(0);
    expect(count()).toBe('1');
  });

  it('a fresh publish refuses a remote that already has commits and points to --update', () => {
    const out = freshOut();
    const r = publish(root, '--out', out, '--push', url);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('--update');
    expect(existsSync(out)).toBe(false);
    expect(count()).toBe('1');
  });

  it('--update stops on a scan finding before anything is written', () => {
    const leaky = repo({ ...BASE, 'src/leak.ts': `// ${k('jane.doe', '@', 'gmail.com')}\n` });
    const out = freshOut();
    const r = publish(leaky, '--out', out, '--update', url, '--push', url);
    expect(r.status).toBe(1);
    expect(existsSync(out)).toBe(false);
    expect(count()).toBe('1');
  });

  it('--update refuses a --push to a different URL', () => {
    const r = publish(root, '--out', freshOut(), '--update', url, '--push', `${url}-other`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('same URL');
  });

  it('--update adds one commit on top, fast-forward, with deletions, and prints the diffstat', () => {
    const first = git(bare, 'rev-parse', 'main').trim();
    writeFileSync(join(root, 'src/index.ts'), "export const site = 'https://www.podu.dev';\n");
    writeFiles(root, { 'src/new.ts': 'export const fresh = 2;\n' });
    rmSync(join(root, 'src/gone.ts'));
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'change');
    const r = publish(root, '--out', freshOut(), '--update', url, '--push', url);
    expect(r.status, r.all).toBe(0);
    expect(count()).toBe('2');
    expect(git(bare, 'rev-parse', 'main~1').trim()).toBe(first);
    expect(git(bare, 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%B', 'main').trim()).toBe(
      'podu-bot <hello@podu.dev>|podu-bot <hello@podu.dev>|Podu app source update',
    );
    expect(tree()).toEqual(['package.json', 'src/index.ts', 'src/new.ts', 'tests/ip.test.ts']);
    expect(r.stdout).toMatch(/3 files changed/);
  });

  it('--update with nothing changed makes no commit', () => {
    const out = freshOut();
    const r = publish(root, '--out', out, '--update', url, '--push', url);
    expect(r.status, r.all).toBe(0);
    expect(r.stdout).toContain('No changes');
    expect(count()).toBe('2');
    expect(git(out, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
  });

  it('--update without --push commits locally and prints the push command', () => {
    writeFiles(root, { 'src/later.ts': 'export const later = 3;\n' });
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'later');
    const out = freshOut();
    const r = publish(root, '--out', out, '--update', url);
    expect(r.status, r.all).toBe(0);
    expect(r.stdout).toContain(`git -C ${out} push ${url} HEAD:main`);
    expect(git(out, 'log', '-1', '--format=%s').trim()).toBe('Podu app source update');
    expect(count()).toBe('2');
  });
});
