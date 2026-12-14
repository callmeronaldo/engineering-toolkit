import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { projectRoot } from '../../cli/main.mjs';

const script = path.join(projectRoot, 'src/tools/git/scripts/branch');
const toolkit = path.join(projectRoot, 'toolkit');
const temporaryRoot = path.join(projectRoot, '.local/tests');
fs.mkdirSync(temporaryRoot, { recursive: true, mode: 0o700 });

function fixture(t, conflict = false, direction = '', objectFormat = 'sha1') {
  const root = fs.mkdtempSync(path.join(temporaryRoot, 'rebase-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repository');
  const templates = path.join(root, 'templates');
  fs.mkdirSync(templates);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    HOME: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1', GIT_TEMPLATE_DIR: templates, GIT_TERMINAL_PROMPT: '0',
    GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':', BASH_ENV: '/dev/null', LC_ALL: 'C',
    TOOLKIT_STATE: path.join(root, 'state.json'),
  };
  function run(program, args, options = {}) {
    return spawnSync(program, args, { cwd: repo, env, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, ...options });
  }
  function git(...args) {
    const result = run('git', args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout.trim();
  }
  const file = (name, content) => fs.writeFileSync(path.join(repo, name), content);
  fs.mkdirSync(repo);
  git('init', '-q', '--initial-branch=master', ...(objectFormat === 'sha256' ? ['--object-format=sha256'] : []));
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  file('shared.txt', 'base\n'); file('unrelated.txt', 'original\n');
  git('add', 'shared.txt', 'unrelated.txt'); git('commit', '-qm', 'base');
  git('switch', '-qc', 'feature/test');
  if (direction === 'feature-deletes') git('rm', '-q', 'shared.txt');
  else {
    if (conflict) file('shared.txt', 'feature\n'); else file('feature.txt', 'feature\n');
    git('add', conflict ? 'shared.txt' : 'feature.txt');
  }
  git('commit', '-qm', 'feature');
  const original = git('rev-parse', 'HEAD');
  git('switch', '-q', 'master');
  if (direction === 'target-deletes') git('rm', '-q', 'shared.txt');
  else {
    if (conflict) file('shared.txt', 'master\n'); else file('target.txt', 'target\n');
    git('add', conflict ? 'shared.txt' : 'target.txt');
  }
  git('commit', '-qm', 'target');
  git('switch', '-q', 'feature/test');
  const stateFile = path.join(repo, '.git/rebase-branch/state');
  const state = () => fs.existsSync(stateFile);
  const startArgs = () => ['--expected-branch', git('rev-parse', 'HEAD'), '--expected-base', git('rev-parse', 'master')];
  const finishArgs = () => {
    const values = Object.fromEntries(fs.readFileSync(stateFile, 'utf8').trim().split('\n').map(line => {
      const index = line.indexOf('='); return [line.slice(0, index), line.slice(index + 1)];
    }));
    return ['--expected-original', values.ORIG, '--expected-base', values.MASTER, '--expected-semantic', git('rev-parse', 'HEAD')];
  };
  const execute = (...args) => run('bash', [script, ...args, ...(args[0] === 'start' ? startArgs() : args[0] === 'finish' ? finishArgs() : [])]);
  return { root, repo, env, run, git, file, execute, state, original, startArgs, finishArgs };
}

function submoduleFixture(t, sharedObjects = false) {
  const f = fixture(t);
  const sub = path.join(f.root, 'submodule-source'); fs.mkdirSync(sub);
  const subGit = (...args) => {
    const result = f.run('git', args, { cwd: sub });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout.trim();
  };
  const write = content => fs.writeFileSync(path.join(sub, 'value'), content);
  subGit('init', '-q', '--initial-branch=master');
  subGit('config', 'user.name', 'Fixture'); subGit('config', 'user.email', 'fixture@example.invalid');
  write('base\n'); subGit('add', 'value'); subGit('commit', '-qm', 'base'); const base = subGit('rev-parse', 'HEAD');
  subGit('switch', '-qc', 'feature'); write('feature\n'); subGit('commit', '-qam', 'feature'); const feature = subGit('rev-parse', 'HEAD');
  subGit('switch', '-q', 'master'); write('master\n'); subGit('commit', '-qam', 'master'); const master = subGit('rev-parse', 'HEAD');
  write('resolution\n'); subGit('commit', '-qam', 'resolution'); const resolution = subGit('rev-parse', 'HEAD');

  f.git('switch', '-q', 'master');
  f.git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'dep');
  f.git('-C', 'dep', 'checkout', '-q', base); f.git('add', '.gitmodules', 'dep'); f.git('commit', '-qm', 'add submodule');
  f.git('switch', '-qc', 'feature/submodule');
  f.git('-C', 'dep', 'checkout', '-q', feature); f.git('add', 'dep'); f.git('commit', '-qm', 'feature submodule');
  f.git('switch', '-q', 'master');
  f.git('-C', 'dep', 'checkout', '-q', master); f.git('add', 'dep'); f.git('commit', '-qm', 'master submodule');
  f.git('switch', '-q', 'feature/submodule'); f.git('-C', 'dep', 'checkout', '-q', feature);
  if (sharedObjects) f.git('fetch', '-q', sub, feature, resolution);
  return { ...f, feature, resolution };
}

test('conflict-free rebase retains the semantic tree, backup and untracked files', t => {
  const f = fixture(t);
  f.file('scratch.txt', 'keep untracked\n');
  const start = f.execute('start', 'feature/test', '--base', 'master', '--no-fetch');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  assert(f.state());
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), f.original);
  const tree = f.git('rev-parse', 'HEAD^{tree}');
  const finish = f.execute('finish');
  assert.equal(finish.status, 0, finish.stdout + finish.stderr);
  assert.equal(f.git('branch', '--show-current'), 'feature/test');
  assert.equal(f.git('rev-parse', 'HEAD^{tree}'), tree);
  assert.equal(f.git('rev-parse', 'refs/heads/backup/feature-test-before-rebase'), f.original);
  assert.equal(f.git('log', '-1', '--format=%s'), 'feature');
  assert.equal(fs.readFileSync(path.join(f.repo, 'scratch.txt'), 'utf8'), 'keep untracked\n');
  assert(!f.state());
});

test('approved full SHAs also work in a SHA-256 Git repository', t => {
  const f = fixture(t, false, '', 'sha256');
  assert.equal(f.original.length, 64);
  const start = f.execute('start', '-n', '-b', 'master');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  const tree = f.git('rev-parse', 'HEAD^{tree}');
  const finish = f.execute('finish');
  assert.equal(finish.status, 0, finish.stdout + finish.stderr);
  assert.equal(f.git('rev-parse', 'HEAD^{tree}'), tree);
});

test('both passes keep unrelated refs fixed even when rebase.updateRefs is enabled', t => {
  const f = fixture(t);
  f.git('config', 'rebase.updateRefs', 'true');
  f.git('branch', 'other-work', f.original);
  const start = f.execute('start', '-n', '-b', 'master');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  assert.equal(f.git('rev-parse', 'refs/heads/other-work'), f.original);
  assert.equal(f.git('rev-parse', 'refs/heads/backup/feature-test-before-rebase'), f.original);
  const finish = f.execute('finish');
  assert.equal(finish.status, 0, finish.stdout + finish.stderr);
  assert.equal(f.git('rev-parse', 'refs/heads/other-work'), f.original);
  assert.equal(f.git('rev-parse', 'refs/heads/backup/feature-test-before-rebase'), f.original);
});

test('semantic conflict resolution becomes one separate commit with the exact first-pass tree', t => {
  const f = fixture(t, true);
  const start = f.execute('start', '-n', '-b', 'master', 'feature/test');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  assert.match(start.stdout, /Unmerged files/);
  assert.equal(f.git('diff', '--name-only', '--diff-filter=U'), 'shared.txt');
  f.file('shared.txt', 'master\nfeature\n');
  f.git('add', '--', 'shared.txt');
  f.git('-c', 'core.editor=true', 'rebase', '--continue');
  const tree = f.git('rev-parse', 'HEAD^{tree}');
  const finish = f.execute('finish');
  assert.equal(finish.status, 0, finish.stdout + finish.stderr);
  assert.equal(f.git('rev-parse', 'HEAD^{tree}'), tree);
  assert.equal(f.git('show', 'HEAD^:shared.txt'), 'feature');
  assert.equal(f.git('show', 'HEAD:shared.txt'), 'master\nfeature');
  assert.match(f.git('log', '-1', '--format=%s'), /^Resolve rebase conflicts of feature\/test onto master$/);
  assert.equal(f.git('rev-parse', 'refs/heads/backup/feature-test-before-rebase'), f.original);
});

test('mechanical baseline handles modify/delete conflicts without changing the semantic tree', t => {
  for (const direction of ['target-deletes', 'feature-deletes']) {
    const f = fixture(t, true, direction);
    const start = f.execute('start', '-n', '-b', 'master');
    assert.equal(start.status, 0, start.stdout + start.stderr);
    assert.equal(f.git('diff', '--name-only', '--diff-filter=U'), 'shared.txt');
    f.file('shared.txt', 'semantic resolution\n');
    f.git('add', 'shared.txt'); f.git('-c', 'core.editor=true', 'rebase', '--continue');
    const tree = f.git('rev-parse', 'HEAD^{tree}');
    const finish = f.execute('finish');
    assert.equal(finish.status, 0, `${direction}: ${finish.stdout}${finish.stderr}`);
    assert.equal(f.git('rev-parse', 'HEAD^{tree}'), tree);
    assert.equal(f.git('show', 'HEAD:shared.txt'), 'semantic resolution');
    if (direction === 'feature-deletes') assert.notEqual(f.run('git', ['cat-file', '-e', 'HEAD^:shared.txt']).status, 0);
    else assert.equal(f.git('show', 'HEAD^:shared.txt'), 'feature');
  }
});

test('finish resumes only an unchanged pass-2 conflict or completed baseline', t => {
  for (const stop of ['rm', 'commit-tree']) {
    const f = fixture(t, true, 'feature-deletes');
    assert.equal(f.execute('start', '-n', '-b', 'master').status, 0);
    f.file('shared.txt', 'semantic resolution\n');
    f.git('add', 'shared.txt'); f.git('rebase', '--continue');
    const tree = f.git('rev-parse', 'HEAD^{tree}');
    const args = [script, 'finish', ...f.finishArgs()];
    const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { env: f.env, encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(f.root, 'git'), `#!/bin/sh\nif [ "$2" = "${stop}" ] || [ "$3" = "${stop}" ]; then echo interrupted >&2; exit 128; fi\nexec "${real}" "$@"\n`, { mode: 0o700 });
    const interrupted = f.run('bash', args, { env: { ...f.env, PATH: `${f.root}:${f.env.PATH}` } });
    assert.match(interrupted.stderr, /interrupted/);
    assert.equal(f.git('rev-parse', 'feature/test'), f.original);
    assert.match(f.execute('status').stdout, /pass 2 checkpoint recorded/);
    assert.notEqual(f.run('bash', args).status, 0);
    f.file('unrelated.txt', 'keep me\n');
    assert.notEqual(f.run('bash', [...args, '--resume']).status, 0);
    assert.equal(fs.readFileSync(path.join(f.repo, 'unrelated.txt'), 'utf8'), 'keep me\n');
    f.file('unrelated.txt', 'original\n');
    const resumed = f.run('bash', [...args, '--resume']);
    assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
    assert.equal(f.git('rev-parse', 'feature/test^{tree}'), tree);
    assert(!f.state());
  }
});

function interruptedFinish(t, stop) {
  const f = fixture(t, true);
  assert.equal(f.execute('start', '-n', '-b', 'master').status, 0);
  f.file('shared.txt', 'semantic resolution\n');
  f.git('add', 'shared.txt'); f.git('rebase', '--continue');
  const args = [script, 'finish', ...f.finishArgs()];
  const semantic = f.git('branch', '--show-current');
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { env: f.env, encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(f.root, 'git'), `#!/bin/sh
"${real}" "$@" || exit $?
case "$STOP:$1" in
  update:update-ref) exit 97 ;;
  switch:switch) [ "$("${real}" branch --show-current)" != feature/test ] || exit 97 ;;
  cleanup:update-ref) [ "$("${real}" branch --show-current)" != feature/test ] || exit 97 ;;
esac\n`, { mode: 0o700 });
  const interrupted = f.run('bash', args, { env: { ...f.env, STOP: stop, PATH: `${f.root}:${f.env.PATH}` } });
  assert.notEqual(interrupted.status, 0, interrupted.stdout);
  const final = f.git('rev-parse', 'feature/test');
  assert.notEqual(final, f.original);
  assert.equal(f.git('rev-parse', `${final}^{tree}`), f.git('rev-parse', `${args.at(-1)}^{tree}`));
  assert(f.state());
  return { ...f, final, semantic, args, resume: () => f.run('bash', [...args, '--resume']) };
}

test('resume finishes checkout and cleanup without recreating or moving the final commit', t => {
  for (const stop of ['update', 'switch', 'cleanup']) {
    const f = interruptedFinish(t, stop);
    const status = f.execute('status');
    assert.match(status.stdout, /target updated; cleanup pending/);
    assert(status.stdout.includes(f.args.at(-1)) && status.stdout.includes(f.final));
    assert.equal(f.git('branch', '--show-current') === 'feature/test', stop !== 'update');
    assert.equal(f.git('branch', '--list', 'tmp/*') === '', stop === 'cleanup');
    const history = f.git('reflog', 'show', 'feature/test');
    assert.notEqual(f.run('bash', f.args).status, 0);
    assert.notEqual(f.execute('abort').status, 0);
    if (stop === 'switch') f.git('branch', '-D', f.semantic); // One temporary ref already removed.
    f.file('scratch.txt', 'keep\n');
    const result = f.resume();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.git('branch', '--show-current'), 'feature/test');
    assert.equal(f.git('rev-parse', 'HEAD'), f.final);
    assert.equal(f.git('reflog', 'show', 'feature/test'), history);
    assert.equal(f.git('rev-parse', 'backup/feature-test-before-rebase'), f.original);
    assert.equal(f.git('branch', '--list', 'tmp/*'), '');
    assert.equal(fs.readFileSync(path.join(f.repo, 'scratch.txt'), 'utf8'), 'keep\n');
    assert(!f.state());
  }
});

test('final recovery preserves changed refs, worktree contents and the recovery state', t => {
  const f = interruptedFinish(t, 'update');
  const baseline = f.git('branch', '--show-current');
  const reject = () => { assert.notEqual(f.resume().status, 0); assert(f.state()); };
  assert.notEqual(f.run('bash', [...f.args.slice(0, -1), f.original, '--resume']).status, 0);
  f.file('unrelated.txt', 'local edit\n');
  reject();
  assert.equal(fs.readFileSync(path.join(f.repo, 'unrelated.txt'), 'utf8'), 'local edit\n');
  f.file('unrelated.txt', 'original\n');
  f.git('branch', '-f', f.semantic, 'master');
  reject();
  assert.equal(f.git('rev-parse', f.semantic), f.git('rev-parse', 'master'));
  f.git('branch', '-f', f.semantic, f.args.at(-1));
  f.git('branch', '-f', 'feature/test', 'master');
  reject();
  assert.equal(f.git('rev-parse', 'feature/test'), f.git('rev-parse', 'master'));
  assert.equal(f.git('branch', '--show-current'), baseline);
  f.git('branch', '-f', 'feature/test', f.final);
  f.git('worktree', 'add', '-q', path.join(f.root, 'other'), f.semantic);
  reject();
  assert.equal(f.git('rev-parse', f.semantic), f.args.at(-1));
});

test('cleanup rejects a changed temporary tip even when checkout already succeeded', t => {
  const f = interruptedFinish(t, 'update');
  const baseline = f.git('branch', '--show-current');
  const hook = path.join(f.repo, '.git/hooks/post-checkout');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh\ngit branch -f ${f.semantic} master\n`, { mode: 0o700 });
  assert.notEqual(f.resume().status, 0);
  assert.equal(f.git('branch', '--show-current'), 'feature/test');
  assert.equal(f.git('rev-parse', 'HEAD'), f.final);
  assert.equal(f.git('rev-parse', f.semantic), f.git('rev-parse', 'master'));
  assert.equal(f.git('rev-parse', baseline), f.git('rev-parse', 'HEAD^'));
  assert(f.state());
});

test('submodule fallback preserves untracked files when stage-3 object is not in the superproject', t => {
  const f = submoduleFixture(t);
  f.git('config', 'submodule.dep.ignore', 'untracked');
  const start = f.execute('start', '-n', '-b', 'master', 'feature/submodule');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  assert.match(f.git('ls-files', '-u', '--', 'dep'), /160000 .* 3\tdep/);
  assert.notEqual(f.run('git', ['cat-file', '-e', ':3:dep']).status, 0);
  f.git('update-index', '--cacheinfo', `160000,${f.feature},dep`);
  f.git('-c', 'core.editor=true', 'rebase', '--continue');
  const tree = f.git('rev-parse', 'HEAD^{tree}');
  const sentinel = path.join(f.repo, 'dep', 'untracked.txt'); fs.writeFileSync(sentinel, 'preserve\n');
  const finish = f.execute('finish');
  assert.equal(finish.status, 0, finish.stdout + finish.stderr);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'preserve\n');
  assert.equal(f.git('rev-parse', 'HEAD^{tree}'), tree);
  assert.equal(f.git('rev-parse', 'HEAD:dep'), f.feature);
});

test('a recursive submodule checkout preserves an obstructing untracked file', t => {
  const f = submoduleFixture(t);
  const source = path.join(f.root, 'submodule-source');
  fs.writeFileSync(path.join(source, 'untracked.txt'), 'tracked on target\n');
  f.git('-C', source, 'add', 'untracked.txt'); f.git('-C', source, 'commit', '-qm', 'target adds path');
  const target = f.git('-C', source, 'rev-parse', 'HEAD');
  f.git('switch', '-q', 'master');
  f.git('-C', 'dep', '-c', 'protocol.file.allow=always', 'fetch', '-q', 'origin', 'master');
  f.git('-C', 'dep', 'checkout', '-q', target); f.git('add', 'dep'); f.git('commit', '-qm', 'update target submodule');
  f.git('switch', '-q', 'feature/submodule'); f.git('-C', 'dep', 'checkout', '-q', f.feature);
  f.git('config', 'submodule.recurse', 'true'); f.git('config', 'submodule.dep.ignore', 'untracked');
  const sentinel = path.join(f.repo, 'dep', 'untracked.txt'); fs.writeFileSync(sentinel, 'user data\n');
  const start = f.execute('start', '-n', '-b', 'master', 'feature/submodule');
  assert(f.state(), start.stdout + start.stderr);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'user data\n');
});

test('a deleted submodule is removed from the index without deleting its working directory', t => {
  const f = submoduleFixture(t);
  f.git('reset', '--hard', '-q', 'master^');
  f.git('rm', '--cached', '-q', '--', 'dep'); f.git('commit', '-qm', 'delete submodule');
  const sentinel = path.join(f.repo, 'dep', 'untracked.txt'); fs.writeFileSync(sentinel, 'preserve\n');
  const start = f.execute('start', '-n', '-b', 'master', 'feature/submodule');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  f.git('update-index', '--force-remove', '--', 'dep');
  f.git('-c', 'core.editor=true', 'rebase', '--continue');
  const tree = f.git('rev-parse', 'HEAD^{tree}');
  const finish = f.execute('finish');
  assert.equal(finish.status, 0, finish.stdout + finish.stderr);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'preserve\n');
  assert.equal(f.git('rev-parse', 'HEAD^{tree}'), tree);
  assert.equal(f.git('ls-tree', 'HEAD', '--', 'dep'), '');
});

test('dirty tracked submodule files are rejected even when Git is configured to ignore them', t => {
  const f = submoduleFixture(t);
  f.git('config', 'diff.ignoreSubmodules', 'all');
  const trackedFile = path.join(f.repo, 'dep', 'value'); fs.writeFileSync(trackedFile, 'unsaved\n');
  const start = f.execute('start', '-n', '-b', 'master', 'feature/submodule');
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /index or tracked files are dirty/);
  assert.equal(fs.readFileSync(trackedFile, 'utf8'), 'unsaved\n');
  assert(!f.state());
});

test('final tree comparison ignores Git diff.ignoreSubmodules configuration', t => {
  const f = submoduleFixture(t, true);
  f.git('config', 'diff.ignoreSubmodules', 'all');
  const start = f.execute('start', '-n', '-b', 'master', 'feature/submodule');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  assert.equal(f.run('git', ['cat-file', '-e', ':3:dep']).status, 0);
  f.git('update-index', '--cacheinfo', `160000,${f.resolution},dep`);
  f.git('-c', 'core.editor=true', 'rebase', '--continue');
  f.git('-C', 'dep', 'checkout', '-q', f.resolution);
  const tree = f.git('rev-parse', 'HEAD^{tree}');
  const finish = f.execute('finish');
  assert.equal(finish.status, 0, finish.stdout + finish.stderr);
  assert.equal(f.git('rev-parse', 'HEAD^{tree}'), tree);
  assert.equal(f.git('rev-parse', 'HEAD:dep'), f.resolution);
});

test('mechanical fallback stops before replacing a submodule with a file', t => {
  const f = fixture(t, true, 'target-deletes');
  assert.equal(f.execute('start', '-n', '-b', 'master').status, 0);
  f.file('shared.txt', 'semantic\n'); f.git('add', 'shared.txt');
  f.git('-c', 'core.editor=true', 'rebase', '--continue');
  f.file('untracked-sentinel', 'preserve\n');
  const bin = path.join(f.root, 'fake-bin'); fs.mkdirSync(bin);
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { env: f.env, encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nif [ "$1" = --literal-pathspecs ] && [ "$2" = ls-files ]; then\n  printf "160000 %s 2\\n100644 %s 3\\n" "$DUMMY_OID" "$DUMMY_OID"\n  exit 0\nfi\nexec "$REAL_GIT" "$@"\n', { mode: 0o700 });
  const env = { ...f.env, PATH: `${bin}:${f.env.PATH}`, REAL_GIT: realGit, DUMMY_OID: '0'.repeat(40) };
  const finish = f.run('bash', [script, 'finish', ...f.finishArgs()], { env });
  assert.notEqual(finish.status, 0); assert.match(finish.stderr, /cannot safely replace submodule/);
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), f.original);
  assert.equal(fs.readFileSync(path.join(f.repo, 'untracked-sentinel'), 'utf8'), 'preserve\n');
  assert(f.state());
});

test('mechanical conflict paths are literal, even when filenames contain glob characters', t => {
  const f = fixture(t);
  f.git('switch', '-q', 'master');
  f.file('file[1].txt', 'base\n'); f.file('file1.txt', 'guard\n');
  f.git('add', '--all'); f.git('commit', '-qm', 'add names');
  f.git('switch', '-qc', 'feature/pattern');
  f.git('--literal-pathspecs', 'rm', '-q', '--', 'file[1].txt'); f.git('commit', '-qm', 'delete literal');
  f.git('switch', '-q', 'master'); f.file('file[1].txt', 'master\n');
  f.git('--literal-pathspecs', 'add', '--', 'file[1].txt'); f.git('commit', '-qm', 'modify literal');
  f.git('switch', '-q', 'feature/pattern');
  const start = f.execute('start', '-n', '-b', 'master', 'feature/pattern');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  f.git('--literal-pathspecs', 'rm', '-f', '--', 'file[1].txt');
  f.git('-c', 'core.editor=true', 'rebase', '--continue');
  const finish = f.execute('finish');
  assert.equal(finish.status, 0, finish.stdout + finish.stderr);
  assert.equal(f.git('show', 'HEAD:file1.txt'), 'guard');
  assert.doesNotMatch(f.git('log', '-1', '--format=%s'), /^Resolve rebase conflicts/);
});

test('start requires approved SHAs and rejects changed branch or base before creating state', t => {
  const branch = fixture(t);
  const missing = branch.run('bash', [script, 'start', '-n', '-b', 'master']);
  assert.notEqual(missing.status, 0); assert.match(missing.stderr, /--expected-branch/);
  const approvedBranch = branch.startArgs();
  branch.git('commit', '--allow-empty', '-qm', 'new branch work');
  const newTip = branch.git('rev-parse', 'HEAD');
  const staleBranch = branch.run('bash', [script, 'start', '-n', '-b', 'master', ...approvedBranch]);
  assert.notEqual(staleBranch.status, 0); assert.match(staleBranch.stderr, /changed since approval/);
  assert.equal(branch.git('rev-parse', 'HEAD'), newTip); assert(!branch.state());
  assert.notEqual(branch.run('git', ['show-ref', '--verify', '-q', 'refs/heads/backup/feature-test-before-rebase']).status, 0);

  const base = fixture(t);
  const approvedBase = base.startArgs();
  const old = base.git('rev-parse', 'master');
  const next = base.git('commit-tree', `${old}^{tree}`, '-p', old, '-m', 'new base');
  base.git('update-ref', 'refs/heads/master', next, old);
  const staleBase = base.run('bash', [script, 'start', '-n', '-b', 'master', ...approvedBase]);
  assert.notEqual(staleBase.status, 0); assert.match(staleBase.stderr, /base ref .* changed since approval/);
  assert.equal(base.git('rev-parse', 'HEAD'), base.original); assert(!base.state());
});

test('start stops before creating state if its approved base moves during fetch', t => {
  const f = fixture(t);
  const approved = f.startArgs();
  const old = f.git('rev-parse', 'master');
  const next = f.git('commit-tree', `${old}^{tree}`, '-p', old, '-m', 'fetched base');
  const bin = path.join(f.root, 'fake-bin'); fs.mkdirSync(bin);
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { env: f.env, encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nif [ "$1" = fetch ]; then exec "$REAL_GIT" update-ref refs/heads/master "$NEW_BASE" "$OLD_BASE"; fi\nexec "$REAL_GIT" "$@"\n', { mode: 0o700 });
  const env = { ...f.env, PATH: `${bin}:${f.env.PATH}`, REAL_GIT: realGit, NEW_BASE: next, OLD_BASE: old };
  const start = f.run('bash', [script, 'start', '-b', 'master', ...approved], { env });
  assert.notEqual(start.status, 0); assert.match(start.stderr, /base ref .* changed since approval/);
  assert.equal(f.git('rev-parse', 'master'), next);
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), f.original); assert(!f.state());
});

test('finish rejects a semantic tip changed after approval', t => {
  const f = fixture(t);
  assert.equal(f.execute('start', '-n', '-b', 'master').status, 0);
  const approved = f.finishArgs();
  const status = f.execute('status');
  assert.match(status.stdout, new RegExp(`semantic tip: ${f.git('rev-parse', 'HEAD')}`));
  f.git('commit', '--allow-empty', '-qm', 'later work');
  const newSemantic = f.git('rev-parse', 'HEAD');
  const finish = f.run('bash', [script, 'finish', ...approved]);
  assert.notEqual(finish.status, 0); assert.match(finish.stderr, /semantic result changed since approval/);
  assert.equal(f.git('rev-parse', 'HEAD'), newSemantic);
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), f.original);
  assert(f.state());
});

test('start rejects staged changes even when the working tree matches HEAD', t => {
  const f = fixture(t);
  f.file('feature.txt', 'staged\n'); f.git('add', 'feature.txt');
  f.file('feature.txt', 'feature\n');
  const index = f.git('diff', '--cached', '--', 'feature.txt');
  assert.equal(f.run('git', ['diff', '--quiet', 'HEAD', '--']).status, 0);
  const start = f.execute('start', 'feature/test', '--base', 'master', '--no-fetch');
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /index or tracked files are dirty/);
  assert.equal(f.git('branch', '--show-current'), 'feature/test');
  assert.equal(f.git('diff', '--cached', '--', 'feature.txt'), index);
  assert.equal(fs.readFileSync(path.join(f.repo, 'feature.txt'), 'utf8'), 'feature\n');
  assert(!f.state());
});

test('mutating commands reject an occupied worktree lock and release their own lock', t => {
  const f = fixture(t);
  const lock = path.join(f.repo, '.git/rebase-branch.lock');
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), 'fixture');
  const blocked = f.execute('start', '-n', '-b', 'master');
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /another rebase-branch command/);
  assert.equal(fs.readFileSync(path.join(lock, 'pid'), 'utf8'), 'fixture');
  assert(!f.state());
  fs.rmSync(lock, { recursive: true });
  const start = f.execute('start', '-n', '-b', 'master');
  assert.equal(start.status, 0, start.stdout + start.stderr);
  assert(!fs.existsSync(lock));
  const abort = f.execute('abort');
  assert.equal(abort.status, 0, abort.stdout + abort.stderr);
  assert(!fs.existsSync(lock));
});

test('cancelling a running command releases the worktree lock', async t => {
  const f = fixture(t);
  const bin = path.join(f.root, 'fake-bin'); fs.mkdirSync(bin);
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { env: f.env, encoding: 'utf8' }).stdout.trim();
  assert(realGit);
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nif [ "$1" = fetch ]; then : > "$BLOCK_READY"; trap "exit 143" TERM; while :; do sleep 1; done; fi\nexec "$REAL_GIT" "$@"\n', { mode: 0o700 });
  const marker = path.join(f.root, 'fetch-ready');
  const env = { ...f.env, PATH: `${bin}:${f.env.PATH}`, REAL_GIT: realGit, BLOCK_READY: marker };
  const child = spawn('bash', [script, 'start', '-b', 'master', ...f.startArgs()], { cwd: f.repo, env, detached: true, stdio: 'ignore' });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } });
  for (let i = 0; i < 200 && !fs.existsSync(marker); ++i) await new Promise(resolve => setTimeout(resolve, 10));
  assert(fs.existsSync(marker));
  const lock = path.join(f.repo, '.git/rebase-branch.lock');
  assert(fs.existsSync(path.join(lock, 'pid')));
  process.kill(-child.pid, 'SIGTERM');
  await once(child, 'close');
  assert(!fs.existsSync(lock));
  assert(!f.state());
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), f.original);
});

test('start never overwrites a state file created concurrently', t => {
  const f = fixture(t);
  const bin = path.join(f.root, 'fake-bin'); fs.mkdirSync(bin);
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { env: f.env, encoding: 'utf8' }).stdout.trim();
  assert(realGit);
  const sentinel = path.join(f.repo, '.git/rebase-branch/state');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ "$1" = rev-list ] && [ "$2" = --merges ]; then\n  mkdir -p "$(dirname "$RACE_STATE")"\n  printf 'other run\\n' > "$RACE_STATE"\nfi\nexec "$REAL_GIT" "$@"\n`, { mode: 0o700 });
  const env = { ...f.env, PATH: `${bin}:${f.env.PATH}`, REAL_GIT: realGit, RACE_STATE: sentinel };
  const start = f.run('bash', [script, 'start', '-n', '-b', 'master', ...f.startArgs()], { env });
  assert.notEqual(start.status, 0);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'other run\n');
  assert.equal(f.git('branch', '--show-current'), 'feature/test');
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), f.original);
});

test('abort preserves an externally advanced target branch and active state', t => {
  const f = fixture(t);
  assert.equal(f.execute('start', '-n', '-b', 'master').status, 0);
  const external = f.git('commit-tree', `${f.original}^{tree}`, '-p', f.original, '-m', 'external work');
  f.git('update-ref', 'refs/heads/feature/test', external, f.original);
  const abort = f.execute('abort');
  assert.notEqual(abort.status, 0);
  assert.match(abort.stderr, /moved since start/);
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), external);
  assert(f.state());
});

test('abort handles an active conflict but refuses to overwrite an untracked file', t => {
  const clean = fixture(t, true);
  assert.equal(clean.execute('start', '-n', '-b', 'master').status, 0);
  const stopped = clean.execute('abort');
  assert.equal(stopped.status, 0, stopped.stdout + stopped.stderr);
  assert.equal(clean.git('rev-parse', 'refs/heads/feature/test'), clean.original);
  assert(!clean.state());

  const blocked = fixture(t, true);
  assert.equal(blocked.execute('start', '-n', '-b', 'master').status, 0);
  blocked.git('rm', '--cached', '-q', 'unrelated.txt');
  blocked.file('unrelated.txt', 'user untracked\n');
  const abort = blocked.execute('abort');
  assert.notEqual(abort.status, 0);
  assert.match(abort.stderr, /cannot safely discard/);
  assert.equal(fs.readFileSync(path.join(blocked.repo, 'unrelated.txt'), 'utf8'), 'user untracked\n');
  assert(fs.existsSync(path.join(blocked.repo, '.git/rebase-merge')));
  assert(blocked.state());
});

test('abort does not discard tracked changes after the semantic rebase finished', t => {
  const f = fixture(t);
  assert.equal(f.execute('start', '-n', '-b', 'master').status, 0);
  f.file('feature.txt', 'unsaved work\n');
  const abort = f.execute('abort');
  assert.notEqual(abort.status, 0);
  assert.match(abort.stderr, /dirty/);
  assert.equal(fs.readFileSync(path.join(f.repo, 'feature.txt'), 'utf8'), 'unsaved work\n');
  assert(f.state());
});

test('finish uses compare-and-swap and preserves a concurrent branch advance', t => {
  const f = fixture(t);
  assert.equal(f.execute('start', '-n', '-b', 'master').status, 0);
  const external = f.git('commit-tree', `${f.original}^{tree}`, '-p', f.original, '-m', 'concurrent work');
  const bin = path.join(f.root, 'fake-bin'); fs.mkdirSync(bin);
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { env: f.env, encoding: 'utf8' }).stdout.trim();
  assert(realGit);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ "$1" = update-ref ] && [ ! -e "$RACE_MARKER" ]; then\n  : > "$RACE_MARKER"\n  "$REAL_GIT" update-ref refs/heads/feature/test "$RACE_NEW" "$RACE_OLD" || exit 1\nfi\nexec "$REAL_GIT" "$@"\n`, { mode: 0o700 });
  const env = { ...f.env, PATH: `${bin}:${f.env.PATH}`, REAL_GIT: realGit,
    RACE_MARKER: path.join(f.root, 'race-marker'), RACE_NEW: external, RACE_OLD: f.original };
  const finish = f.run('bash', [script, 'finish', ...f.finishArgs()], { env });
  assert.notEqual(finish.status, 0);
  assert.match(finish.stderr, /moved during finish/);
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), external);
  assert(f.state());
  assert.equal(f.git('rev-parse', 'refs/heads/backup/feature-test-before-rebase'), f.original);
});

test('finish refuses a target branch newly checked out in another worktree', t => {
  const f = fixture(t);
  assert.equal(f.execute('start', '-n', '-b', 'master').status, 0);
  const other = path.join(f.root, 'other-worktree');
  f.git('worktree', 'add', '-q', other, 'feature/test');
  const finish = f.execute('finish');
  assert.notEqual(finish.status, 0);
  assert.match(finish.stderr, /checked out in another worktree/);
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), f.original);
  assert.match(f.git('branch', '--show-current'), /^tmp\/rebase-feature-test-semantic-\d+$/);
  assert(f.state());
});

test('start rejects merge commits instead of flattening branch history', t => {
  const f = fixture(t);
  f.git('switch', '-qc', 'side'); f.file('side.txt', 'side\n');
  f.git('add', 'side.txt'); f.git('commit', '-qm', 'side');
  f.git('switch', '-q', 'feature/test'); f.file('other.txt', 'other\n');
  f.git('add', 'other.txt'); f.git('commit', '-qm', 'other');
  f.git('merge', '--no-ff', '-qm', 'merge side', 'side');
  const before = f.git('rev-parse', 'HEAD');
  const start = f.execute('start', '-n', '-b', 'master');
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /merge commits/);
  assert.equal(f.git('rev-parse', 'HEAD'), before);
  assert(!f.state());
});

test('start stops if merge-history inspection fails', t => {
  const f = fixture(t);
  const bin = path.join(f.root, 'fake-bin'); fs.mkdirSync(bin);
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { env: f.env, encoding: 'utf8' }).stdout.trim();
  assert(realGit);
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nif [ "$1" = rev-list ] && [ "$2" = --merges ]; then exit 2; fi\nexec "$REAL_GIT" "$@"\n', { mode: 0o700 });
  const start = f.run('bash', [script, 'start', '-n', '-b', 'master', ...f.startArgs()], { env: { ...f.env, PATH: `${bin}:${f.env.PATH}`, REAL_GIT: realGit } });
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /cannot inspect merge commits/);
  assert.equal(f.git('rev-parse', 'refs/heads/feature/test'), f.original);
  assert(!f.state());
});

test('Git versions without --no-update-refs are rejected before touching a repository', t => {
  const f = fixture(t);
  const bin = path.join(f.root, 'old-git'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\necho git version 2.37.9\n', { mode: 0o700 });
  const result = f.run('bash', [script, 'help'], { env: { ...f.env, PATH: `${bin}:${f.env.PATH}` } });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Require git >= 2\.38/);
  assert(!f.state());
});

test('toolkit rejects a branch advanced after the approved start preview', t => {
  const f = fixture(t);
  const cli = args => {
    const result = f.run(process.execPath, [toolkit, ...args]);
    return { ...result, body: JSON.parse(result.stdout) };
  };
  assert.equal(cli(['init', '--yes']).status, 0);
  const input = path.join(f.root, 'stale-start.json');
  fs.writeFileSync(input, JSON.stringify({ branch: 'feature/test', base: 'master', expectedBranch: f.original, expectedBase: f.git('rev-parse', 'master'), noFetch: true }));
  const start = ['run', 'git', 'rebase-start', '--input', input, '--cwd', f.repo];
  const preview = cli([...start, '--dry-run']);
  assert.equal(preview.status, 0, preview.stdout);
  f.git('commit', '--allow-empty', '-qm', 'after preview');
  const newTip = f.git('rev-parse', 'HEAD');
  const result = cli([...start, '--confirm', preview.body.data.confirmation]);
  assert.notEqual(result.status, 0); assert.match(result.body.stderr, /changed since approval/);
  assert.equal(f.git('rev-parse', 'HEAD'), newTip); assert(!f.state());
});

test('toolkit actions require confirmation and preserve the rebase workflow', t => {
  const f = fixture(t);
  const cli = args => {
    const result = f.run(process.execPath, [toolkit, ...args], { cwd: f.repo });
    return { ...result, body: JSON.parse(result.stdout) };
  };
  assert.equal(cli(['init', '--yes']).status, 0);
  const input = path.join(f.root, 'start.json');
  const base = f.git('rev-parse', 'master');
  fs.writeFileSync(input, JSON.stringify({ branch: 'feature/test', base: 'master', expectedBranch: f.original, expectedBase: base, noFetch: true }));
  const start = ['run', 'git', 'rebase-start', '--input', input, '--cwd', f.repo];
  const preview = cli([...start, '--dry-run']);
  assert.equal(preview.status, 0, preview.stdout);
  assert(preview.body.data.args.includes(f.original));
  assert(preview.body.data.args.includes(base));
  assert.equal(cli(start).body.error.code, 'CONFIRMATION');
  assert(!f.state());
  assert.equal(cli([...start, '--confirm', preview.body.data.confirmation]).status, 0);
  const tree = f.git('rev-parse', 'HEAD^{tree}');
  const status = cli(['run', 'git', 'rebase-status', '--cwd', f.repo]);
  assert.equal(status.status, 0); assert.match(status.body.stdout, /Active run/);
  const finishInput = path.join(f.root, 'finish.json');
  fs.writeFileSync(finishInput, JSON.stringify({ expectedOriginal: f.original, expectedBase: base, expectedSemantic: f.git('rev-parse', 'HEAD') }));
  const finish = ['run', 'git', 'rebase-finish', '--input', finishInput, '--cwd', f.repo];
  const finishPreview = cli([...finish, '--dry-run']);
  assert.equal(cli(finish).body.error.code, 'CONFIRMATION');
  const finished = cli([...finish, '--confirm', finishPreview.body.data.confirmation]);
  assert.equal(finished.status, 0, finished.stdout);
  assert.equal(f.git('rev-parse', 'HEAD^{tree}'), tree);
  assert(!f.state());
});
