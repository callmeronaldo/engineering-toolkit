#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { base: null, maxCommits: 50, maxFiles: 200 };
  for (let i = 0; i < argv.length;) {
    const flag = argv[i++];
    const value = argv[i++];
    if (!value || value.startsWith('--')) fail(`Missing value for ${flag}`);
    if (flag === '--base') {
      if (options.base !== null) fail('Duplicate --base');
      if (value.startsWith('-')) fail('Invalid --base reference');
      options.base = value;
    } else if (flag === '--max-commits') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 200) fail('--max-commits must be an integer in 1..200');
      options.maxCommits = n;
    } else if (flag === '--max-files') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 500) fail('--max-files must be an integer in 1..500');
      options.maxFiles = n;
    } else {
      fail(`Unknown argument: ${flag}`);
    }
  }
  return options;
}

const gitEnv = { ...process.env };
for (const key of [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
]) {
  delete gitEnv[key];
}
gitEnv.GIT_TERMINAL_PROMPT = '0';
gitEnv.GIT_OPTIONAL_LOCKS = '0';

function gitRaw(args) {
  return spawnSync('git', ['--no-optional-locks', ...args], {
    env: gitEnv,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

function git(args) {
  const result = gitRaw(args);
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr.trim() || `exit ${result.status}`;
    fail(`git ${args[0]} failed: ${detail}`);
  }
  return result.stdout;
}

function gitOptional(args) {
  const result = gitRaw(args);
  if (result.error || result.status !== 0) return null;
  return result.stdout;
}

function gitPathExists(name, kind) {
  const raw = gitOptional(['rev-parse', '--git-path', name]);
  if (!raw) return false;
  const resolved = path.resolve(process.cwd(), raw.trim());
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (!stat) return false;
  if (kind === 'dir') return stat.isDirectory();
  if (kind === 'file') return stat.isFile();
  return true;
}

function parsePorcelainStatus(raw, maxFiles) {
  const tokens = raw.split('\0');
  const staged = [];
  const unstaged = [];
  const untracked = [];
  const unmerged = [];
  const overlapping = [];
  const unmergedCodes = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    if (token.length < 4 || token[2] !== ' ') fail('Unexpected git status output');
    const x = token[0];
    const y = token[1];
    const code = token.slice(0, 2);
    const filePath = token.slice(3);
    let oldPath = null;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      oldPath = tokens[++i] ?? null;
    }
    if (code === '??') {
      untracked.push(filePath);
      continue;
    }
    if (code === '!!') continue;
    if (unmergedCodes.has(code)) {
      unmerged.push({ path: filePath, code });
      continue;
    }
    const isStaged = x !== ' ' && x !== '?';
    const isUnstaged = y !== ' ' && y !== '?';
    if (isStaged) staged.push({ path: filePath, status: x, ...(oldPath ? { oldPath } : {}) });
    if (isUnstaged) unstaged.push({ path: filePath, status: y });
    if (isStaged && isUnstaged) overlapping.push({ path: filePath, code });
  }

  return {
    clean: staged.length === 0 && unstaged.length === 0 && untracked.length === 0 && unmerged.length === 0,
    counts: {
      staged: staged.length,
      unstaged: unstaged.length,
      untracked: untracked.length,
      unmerged: unmerged.length,
      overlapping: overlapping.length,
    },
    truncated: {
      staged: staged.length > maxFiles,
      unstaged: unstaged.length > maxFiles,
      untracked: untracked.length > maxFiles,
      unmerged: unmerged.length > maxFiles,
      overlapping: overlapping.length > maxFiles,
    },
    staged: staged.slice(0, maxFiles),
    unstaged: unstaged.slice(0, maxFiles),
    untracked: untracked.slice(0, maxFiles),
    unmerged: unmerged.slice(0, maxFiles),
    overlappingPaths: overlapping.slice(0, maxFiles),
  };
}

function parseNumstat(raw) {
  const parts = raw.split('\0');
  let files = 0;
  let added = 0;
  let removed = 0;
  let binaryFiles = 0;
  for (let i = 0; i < parts.length; i++) {
    const record = parts[i];
    if (!record) continue;
    const first = record.indexOf('\t');
    const second = record.indexOf('\t', first + 1);
    if (first < 0 || second < 0) fail('Unexpected git numstat output');
    const a = record.slice(0, first);
    const d = record.slice(first + 1, second);
    if (!record.slice(second + 1)) {
      i += 2;
    }
    files++;
    if (a === '-' && d === '-') {
      binaryFiles++;
    } else {
      added += Number(a);
      removed += Number(d);
    }
  }
  return { files, added, removed, binaryFiles };
}

function parseWorktrees(raw) {
  const list = [];
  let current = null;
  for (const line of raw.split('\n')) {
    if (!line.trim()) {
      if (current) {
        list.push(current);
        current = null;
      }
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (current) list.push(current);
      current = { path: line.slice(9), branch: null, detached: false, bare: false };
    } else if (current && line.startsWith('branch refs/heads/')) {
      current.branch = line.slice('branch refs/heads/'.length);
    } else if (current && line === 'detached') {
      current.detached = true;
    } else if (current && line === 'bare') {
      current.bare = true;
    }
  }
  if (current) list.push(current);
  return list;
}

function classifySubject(subject) {
  for (const [prefix, kind] of [
    ['fixup! ', 'fixup'],
    ['amend! ', 'amend'],
    ['squash! ', 'squash'],
  ]) {
    if (subject.startsWith(prefix)) {
      return { kind, targetSubject: subject.slice(prefix.length) };
    }
  }
  return { kind: 'normal', targetSubject: null };
}

function parseCommits(raw, userEmail, unpushedSet) {
  const commits = [];
  for (const record of raw.split('\x1e')) {
    const trimmed = record.replace(/^\n+/, '');
    if (!trimmed) continue;
    const fields = trimmed.split('\x1f');
    if (fields.length < 8) fail('Unexpected git log output');
    const [sha, shortSha, parentsRaw, authorName, authorEmail, committerEmail, authoredAt, ...subjectParts] = fields;
    const subject = subjectParts.join('\x1f');
    const parents = parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [];
    const { kind, targetSubject } = classifySubject(subject);
    const isCurrentUser = userEmail
      ? authorEmail.toLowerCase() === userEmail.toLowerCase()
      : null;
    const alreadyOnUpstream = unpushedSet === null ? null : !unpushedSet.has(sha);
    commits.push({
      sha,
      shortSha,
      subject,
      kind,
      targetSubject,
      parentsCount: parents.length,
      isMerge: parents.length > 1,
      authorName,
      authorEmail,
      committerEmail,
      authoredAt,
      isCurrentUser,
      alreadyOnUpstream,
    });
  }
  return commits;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const repoRoot = git(['rev-parse', '--show-toplevel']).trim();
  const gitDir = path.resolve(process.cwd(), git(['rev-parse', '--git-dir']).trim());
  const commonDir = path.resolve(process.cwd(), git(['rev-parse', '--git-common-dir']).trim());
  const isLinkedWorktree = gitDir !== commonDir;

  const branchRaw = gitOptional(['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const headShaRaw = gitOptional(['rev-parse', '--verify', 'HEAD^{commit}']);
  const head = {
    unborn: headShaRaw === null,
    detached: branchRaw === null && headShaRaw !== null,
    branch: branchRaw ? branchRaw.trim() : null,
    sha: headShaRaw ? headShaRaw.trim() : null,
    shortSha: headShaRaw ? git(['rev-parse', '--short', 'HEAD^{commit}']).trim() : null,
  };

  const inProgress = {
    rebaseMerge: gitPathExists('rebase-merge', 'dir'),
    rebaseApply: gitPathExists('rebase-apply', 'dir'),
    merge: gitPathExists('MERGE_HEAD', 'file'),
    cherryPick: gitPathExists('CHERRY_PICK_HEAD', 'file'),
    revert: gitPathExists('REVERT_HEAD', 'file'),
    bisect: gitPathExists('BISECT_LOG', 'file'),
    toolkitRebase: gitPathExists('rebase-branch/state', 'file'),
    toolkitRebaseLock: gitPathExists('rebase-branch.lock', 'any'),
  };
  const hasInProgress = Object.values(inProgress).some(Boolean);

  const userEmailRaw = gitOptional(['config', '--get', 'user.email']);
  const userEmail = userEmailRaw ? userEmailRaw.trim() || null : null;

  const statusRaw = git(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const workingTree = parsePorcelainStatus(statusRaw, options.maxFiles);
  const stagedStats = parseNumstat(
    git(['diff', '--cached', '--no-relative', '--numstat', '-z', '--no-ext-diff', '--no-textconv']),
  );
  const unstagedStats = parseNumstat(
    git(['diff', '--no-relative', '--numstat', '-z', '--no-ext-diff', '--no-textconv']),
  );

  let upstream = null;
  if (head.branch) {
    const remote = gitOptional(['config', '--get', `branch.${head.branch}.remote`])?.trim() || null;
    const merge = gitOptional(['config', '--get', `branch.${head.branch}.merge`])?.trim() || null;
    const upstreamRef = gitOptional(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])?.trim() || null;
    const upstreamSha = upstreamRef
      ? gitOptional(['rev-parse', '--verify', '--end-of-options', `${upstreamRef}^{commit}`])?.trim() || null
      : null;
    if (remote || merge || upstreamRef) {
      upstream = {
        ref: upstreamRef,
        remote,
        branch: merge && merge.startsWith('refs/heads/') ? merge.slice('refs/heads/'.length) : null,
        sha: upstreamSha,
        exists: upstreamSha !== null,
      };
    }
  }

  let base = null;
  if (head.unborn && options.base !== null) {
    fail('Cannot compare against --base when HEAD has no commits');
  }
  if (!head.unborn) {
    if (options.base !== null) {
      const baseSha = git(['rev-parse', '--verify', '--end-of-options', `${options.base}^{commit}`]).trim();
      const mergeBase = gitOptional(['merge-base', baseSha, head.sha])?.trim() || null;
      base = { ref: options.base, sha: baseSha, mergeBase, source: 'explicit' };
    } else if (upstream?.exists) {
      const mergeBase = gitOptional(['merge-base', upstream.sha, head.sha])?.trim() || null;
      base = { ref: upstream.ref, sha: upstream.sha, mergeBase, source: 'upstream' };
    }
  }

  let ahead = null;
  let behind = null;
  let totalCommits = 0;
  let commitsTruncated = false;
  let commits = [];
  let unpushedToUpstream = null;
  let unpushedSet = null;

  if (!head.unborn && upstream?.exists) {
    unpushedToUpstream = Number(git(['rev-list', '--count', `${upstream.sha}..HEAD`]).trim());
  }

  if (!head.unborn && base) {
    const counts = git(['rev-list', '--left-right', '--count', `${base.sha}...HEAD`]).trim().split(/\s+/);
    behind = Number(counts[0]);
    ahead = Number(counts[1]);
    totalCommits = ahead;
    commitsTruncated = totalCommits > options.maxCommits;
    if (upstream?.exists && totalCommits <= 2000) {
      const unpushedInRange = git(['rev-list', `${base.sha}..HEAD`, '--not', upstream.sha]).trim();
      unpushedSet = new Set(unpushedInRange ? unpushedInRange.split('\n') : []);
    }
    if (totalCommits > 0) {
      const logRaw = git([
        'log',
        `--max-count=${options.maxCommits}`,
        '--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ce%x1f%aI%x1f%s%x1e',
        `${base.sha}..HEAD`,
      ]);
      commits = parseCommits(logRaw, userEmail, unpushedSet);
    }
  }

  const worktreeRaw = gitOptional(['worktree', 'list', '--porcelain']);
  const worktrees = worktreeRaw ? parseWorktrees(worktreeRaw) : [];

  const backupRefsRaw = gitOptional(['for-each-ref', '--format=%(refname:short)', 'refs/heads/backup/']);
  const allBackupBranches = backupRefsRaw ? backupRefsRaw.trim().split('\n').filter(Boolean) : [];
  const branchSlug = head.branch ? head.branch.replaceAll('/', '-') : null;
  const matchingBackupBranches = branchSlug
    ? allBackupBranches.filter(name => name === `backup/${branchSlug}` || name.startsWith(`backup/${branchSlug}-`))
    : [];

  const windowHasFixup = commits.some(commit => commit.kind !== 'normal');
  const windowHasMerge = commits.some(commit => commit.isMerge);
  const windowHasOtherAuthors = userEmail ? commits.some(commit => commit.isCurrentUser === false) : null;
  const windowHasOnUpstream = unpushedSet !== null ? commits.some(commit => commit.alreadyOnUpstream === true) : null;

  const hasFixupOrSquashCommits = commitsTruncated ? (windowHasFixup ? true : null) : windowHasFixup;
  const hasMergeCommitsInRange = commitsTruncated
    ? Number(git(['rev-list', '--merges', '--count', `${base.sha}..HEAD`]).trim()) > 0
    : windowHasMerge;
  const hasOtherAuthorsInRange = userEmail === null
    ? null
    : (commitsTruncated ? (windowHasOtherAuthors ? true : null) : windowHasOtherAuthors);
  const hasCommitsAlreadyOnUpstream = unpushedSet === null
    ? null
    : (commitsTruncated ? (windowHasOnUpstream ? true : null) : windowHasOnUpstream);

  const warnings = [];
  if (hasInProgress) warnings.push('in_progress_operation');
  if (head.unborn) warnings.push('unborn_head');
  if (head.detached) warnings.push('detached_head');
  if (!head.unborn && !head.detached && !upstream?.exists) warnings.push('no_upstream');
  if (workingTree.counts.unmerged > 0) warnings.push('unmerged_paths');
  if (workingTree.counts.overlapping > 0) warnings.push('staged_unstaged_overlap');
  if (hasMergeCommitsInRange) warnings.push('merge_commits_in_range');
  if (hasOtherAuthorsInRange === true) warnings.push('other_authors_in_range');
  if (hasCommitsAlreadyOnUpstream === true) warnings.push('commits_already_on_upstream');
  if (commitsTruncated) warnings.push('commits_truncated');

  const output = {
    repoRoot,
    gitDir,
    commonDir,
    isLinkedWorktree,
    head,
    userEmail,
    inProgress,
    upstream,
    base,
    range: {
      ahead,
      behind,
      totalCommits,
      returnedCommits: commits.length,
      truncated: commitsTruncated,
      unpushedToUpstream,
      hasFixupOrSquashCommits,
      hasMergeCommitsInRange,
      hasOtherAuthorsInRange,
      hasCommitsAlreadyOnUpstream,
      commits,
    },
    workingTree: {
      ...workingTree,
      stagedStats,
      unstagedStats,
    },
    worktrees: {
      count: worktrees.length,
      linked: worktrees.filter(item => path.resolve(item.path) !== path.resolve(repoRoot)).map(item => ({
        path: item.path,
        branch: item.branch,
        detached: item.detached,
      })),
    },
    backupBranches: {
      matchingCurrentBranch: matchingBackupBranches.slice(0, 20),
      totalBackupBranches: allBackupBranches.length,
    },
    warnings,
  };

  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

main();
