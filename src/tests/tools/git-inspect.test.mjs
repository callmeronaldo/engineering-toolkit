import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { projectRoot } from '../../cli/main.mjs';

const toolkit = path.join(projectRoot, 'toolkit');

function setupEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-git-inspect-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state.json');
  const env = {
    ...process.env,
    HOME: root,
    TOOLKIT_STATE: state,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
  const init = spawnSync(process.execPath, [toolkit, 'init', '--yes'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stdout + init.stderr);

  function git(cwd, args, extraEnv = {}) {
    return execFileSync('git', args, {
      cwd,
      env: { ...env, ...extraEnv },
      encoding: 'utf8',
    }).trim();
  }

  function inspect(cwd, input = null) {
    const args = ['run', 'git', 'inspect', '--cwd', cwd];
    if (input !== null) {
      const file = path.join(root, `input-${Math.random().toString(36).slice(2)}.json`);
      fs.writeFileSync(file, JSON.stringify(input));
      args.push('--input', file);
    }
    const res = spawnSync(process.execPath, [toolkit, ...args], { cwd: root, env, encoding: 'utf8' });
    assert.equal(res.error, undefined);
    return { ...res, json: JSON.parse(res.stdout) };
  }

  return { root, env, git, inspect };
}

test('git inspect reports unborn repository state cleanly and rejects explicit --base', t => {
  const s = setupEnv(t);
  const repo = path.join(s.root, 'unborn');
  fs.mkdirSync(repo);
  s.git(repo, ['init', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'staged.txt'), 'hello\n');
  fs.writeFileSync(path.join(repo, 'untracked.txt'), 'temp\n');
  s.git(repo, ['add', 'staged.txt']);

  const res = s.inspect(repo);
  assert.equal(res.status, 0, res.stdout);
  const data = res.json.data;
  assert.equal(data.head.unborn, true);
  assert.equal(data.head.branch, 'main');
  assert.equal(data.head.sha, null);
  assert.equal(data.base, null);
  assert.equal(data.workingTree.counts.staged, 1);
  assert.equal(data.workingTree.counts.untracked, 1);
  assert.equal(data.workingTree.stagedStats.added, 1);
  assert(data.warnings.includes('unborn_head'));

  const badBase = s.inspect(repo, { base: 'main' });
  assert.equal(badBase.status, 1);
  assert.equal(badBase.json.ok, false);
});

test('git inspect detects overlapping staged/unstaged files, fixup/squash, authors, merges, backups and upstream push status', t => {
  const s = setupEnv(t);
  const remote = path.join(s.root, 'remote.git');
  const repo = path.join(s.root, 'repo');
  s.git(s.root, ['init', '--bare', remote]);
  s.git(s.root, ['clone', remote, repo]);
  s.git(repo, ['config', 'user.name', 'Example User']);
  s.git(repo, ['config', 'user.email', 'user@example.com']);
  s.git(repo, ['checkout', '-b', 'main']);

  fs.writeFileSync(path.join(repo, 'app.txt'), 'v1\n');
  s.git(repo, ['add', 'app.txt']);
  s.git(repo, ['commit', '-m', 'init']);
  s.git(repo, ['push', '-u', 'origin', 'main']);

  s.git(repo, ['checkout', '-b', 'feat/demo']);
  fs.writeFileSync(path.join(repo, 'app.txt'), 'v2\n');
  s.git(repo, ['commit', '-am', 'feat: base feature']);
  s.git(repo, ['push', '-u', 'origin', 'feat/demo']);

  // Add another author's commit, a fixup! commit, and a squash! commit locally (unpushed).
  fs.writeFileSync(path.join(repo, 'other.txt'), 'peer\n');
  s.git(repo, ['add', 'other.txt']);
  s.git(repo, ['commit', '-m', 'chore: peer change'], {
    GIT_AUTHOR_NAME: 'Peer Dev',
    GIT_AUTHOR_EMAIL: 'peer@example.com',
  });
  fs.writeFileSync(path.join(repo, 'app.txt'), 'v3\n');
  s.git(repo, ['commit', '-am', 'fixup! feat: base feature']);
  fs.writeFileSync(path.join(repo, 'app.txt'), 'v4\n');
  s.git(repo, ['commit', '-am', 'squash! feat: base feature']);

  // Create a matching backup branch.
  s.git(repo, ['branch', 'backup/feat-demo-before-rebase']);

  // Stage a change AND make a further unstaged edit on the same file (MM overlap), plus binary + untracked.
  fs.writeFileSync(path.join(repo, 'app.txt'), 'v5-staged\n');
  s.git(repo, ['add', 'app.txt']);
  fs.writeFileSync(path.join(repo, 'app.txt'), 'v6-unstaged\n');
  fs.writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0, 255]));
  s.git(repo, ['add', 'bin.dat']);
  fs.writeFileSync(path.join(repo, 'scratch.tmp'), 'notes\n');

  const headBefore = s.git(repo, ['rev-parse', 'HEAD']);
  const statusBefore = s.git(repo, ['status', '--porcelain=v1']);

  // Default inspect against upstream (origin/feat/demo): 3 unpushed commits.
  const upstreamRes = s.inspect(repo);
  assert.equal(upstreamRes.status, 0, upstreamRes.stdout);
  const d = upstreamRes.json.data;
  assert.equal(d.head.branch, 'feat/demo');
  assert.equal(d.head.sha, headBefore);
  assert.equal(d.upstream.ref, 'origin/feat/demo');
  assert.equal(d.base.source, 'upstream');
  assert.equal(d.range.ahead, 3);
  assert.equal(d.range.behind, 0);
  assert.equal(d.range.unpushedToUpstream, 3);
  assert.equal(d.range.hasFixupOrSquashCommits, true);
  assert.equal(d.range.hasOtherAuthorsInRange, true);
  assert.equal(d.range.hasCommitsAlreadyOnUpstream, false);
  assert.deepEqual(d.range.commits.map(c => c.kind), ['squash', 'fixup', 'normal']);
  assert.equal(d.range.commits[1].targetSubject, 'feat: base feature');
  assert.equal(d.range.commits[2].isCurrentUser, false);
  assert.equal(d.workingTree.counts.overlapping, 1);
  assert.deepEqual(d.workingTree.overlappingPaths, [{ path: 'app.txt', code: 'MM' }]);
  assert.equal(d.workingTree.stagedStats.binaryFiles, 1);
  assert.equal(d.workingTree.counts.untracked, 1);
  assert.deepEqual(d.backupBranches.matchingCurrentBranch, ['backup/feat-demo-before-rebase']);
  assert(d.warnings.includes('staged_unstaged_overlap'));
  assert(d.warnings.includes('other_authors_in_range'));

  // Explicit --base origin/main: 4 commits, 1 already on upstream (origin/feat/demo).
  const baseRes = s.inspect(repo, { base: 'origin/main' });
  assert.equal(baseRes.status, 0, baseRes.stdout);
  const bd = baseRes.json.data;
  assert.equal(bd.base.source, 'explicit');
  assert.equal(bd.range.ahead, 4);
  assert.equal(bd.range.hasCommitsAlreadyOnUpstream, true);
  assert.equal(bd.range.commits[3].alreadyOnUpstream, true);
  assert.equal(bd.range.commits[0].alreadyOnUpstream, false);
  assert(bd.warnings.includes('commits_already_on_upstream'));

  // Truncation honesty when maxCommits=1.
  const trunc = s.inspect(repo, { base: 'origin/main', maxCommits: 1 });
  assert.equal(trunc.status, 0, trunc.stdout);
  assert.equal(trunc.json.data.range.truncated, true);
  assert.equal(trunc.json.data.range.returnedCommits, 1);
  assert.equal(trunc.json.data.range.hasOtherAuthorsInRange, null);
  assert.equal(trunc.json.data.range.hasMergeCommitsInRange, false);
  assert(trunc.json.data.warnings.includes('commits_truncated'));

  // Strictly read-only: HEAD and status untouched.
  assert.equal(s.git(repo, ['rev-parse', 'HEAD']), headBefore);
  assert.equal(s.git(repo, ['status', '--porcelain=v1']), statusBefore);
});

test('git inspect detects detached HEAD, linked worktrees, merge conflicts and toolkit rebase state', t => {
  const s = setupEnv(t);
  const repo = path.join(s.root, 'repo');
  fs.mkdirSync(repo);
  s.git(repo, ['init', '-b', 'main']);
  s.git(repo, ['config', 'user.name', 'Example User']);
  s.git(repo, ['config', 'user.email', 'user@example.com']);

  fs.writeFileSync(path.join(repo, 'file.txt'), 'base\n');
  s.git(repo, ['add', 'file.txt']);
  s.git(repo, ['commit', '-m', 'base']);

  s.git(repo, ['checkout', '-b', 'side']);
  fs.writeFileSync(path.join(repo, 'file.txt'), 'side\n');
  s.git(repo, ['commit', '-am', 'side edit']);

  s.git(repo, ['checkout', 'main']);
  fs.writeFileSync(path.join(repo, 'file.txt'), 'main\n');
  s.git(repo, ['commit', '-am', 'main edit']);

  // Create a detached linked worktree and inspect it.
  const wt = path.join(s.root, 'wt');
  s.git(repo, ['worktree', 'add', '--detach', wt, 'side']);
  const wtRes = s.inspect(wt, { base: 'main' });
  assert.equal(wtRes.status, 0, wtRes.stdout);
  assert.equal(wtRes.json.data.isLinkedWorktree, true);
  assert.equal(wtRes.json.data.head.detached, true);
  assert.equal(wtRes.json.data.range.ahead, 1);
  assert.equal(wtRes.json.data.range.behind, 1);
  assert(wtRes.json.data.warnings.includes('detached_head'));

  // Trigger a merge conflict in main repo + create a synthetic toolkit rebase state file.
  const merge = spawnSync('git', ['merge', 'side'], { cwd: repo, env: s.env, encoding: 'utf8' });
  assert.notEqual(merge.status, 0);
  const rebaseStateDir = path.join(repo, '.git', 'rebase-branch');
  fs.mkdirSync(rebaseStateDir, { recursive: true });
  fs.writeFileSync(path.join(rebaseStateDir, 'state'), 'BRANCH=main\n');

  const conflictRes = s.inspect(repo);
  assert.equal(conflictRes.status, 0, conflictRes.stdout);
  const cd = conflictRes.json.data;
  assert.equal(cd.inProgress.merge, true);
  assert.equal(cd.inProgress.toolkitRebase, true);
  assert.equal(cd.workingTree.counts.unmerged, 1);
  assert.deepEqual(cd.workingTree.unmerged, [{ path: 'file.txt', code: 'UU' }]);
  assert(cd.warnings.includes('in_progress_operation'));
  assert(cd.warnings.includes('unmerged_paths'));
  assert.equal(cd.worktrees.count, 2);
});
