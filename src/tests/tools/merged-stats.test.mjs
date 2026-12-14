import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../../cli/main.mjs';

const toolkit = path.join(projectRoot, 'toolkit');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-merged-stats-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo'), templates = path.join(root, 'templates');
  fs.mkdirSync(repo); fs.mkdirSync(templates);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    HOME: root, TOOLKIT_STATE: path.join(root, 'state.json'),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TEMPLATE_DIR: templates,
    GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: ':', LC_ALL: 'C',
  };
  function git(args, date) {
    const dated = date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {};
    const result = spawnSync('git', args, { cwd: repo, env: { ...env, ...dated }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr); return result.stdout.trim();
  }
  const file = (name, content) => fs.writeFileSync(path.join(repo, name), content);
  git(['init', '-q', '--initial-branch=main']);
  git(['config', 'user.name', 'Fixture']); git(['config', 'user.email', 'fixture@example.invalid']);
  file('base.txt', 'base\n'); git(['add', '.']); git(['commit', '-qm', 'base'], '2025-12-30T12:00:00Z');
  git(['switch', '-qc', 'feature/merge']);
  file('feature.txt', 'one\ntwo\n'); git(['add', '.']); git(['commit', '-qm', 'feature'], '2026-01-15T12:00:00Z');
  git(['switch', '-q', 'main']);
  file('other.txt', 'other\n'); git(['add', '.']); git(['commit', '-qm', 'other'], '2026-01-20T12:00:00Z');
  const beforeMerge = git(['rev-parse', 'HEAD']);
  git(['merge', '--no-ff', '-qm', 'merge feature', 'feature/merge'], '2026-02-01T12:00:00Z');
  const afterMerge = git(['rev-parse', 'HEAD']);
  git(['switch', '-qc', 'feature/squash']);
  file('squash.txt', 'squashed\n'); git(['add', '.']); git(['commit', '-qm', 'squashed feature'], '2026-01-21T12:00:00Z');
  git(['switch', '-q', 'main']); git(['merge', '--squash', '-q', 'feature/squash']);
  git(['commit', '-qm', 'squash landing'], '2026-02-15T12:00:00Z');
  const afterSquash = git(['rev-parse', 'HEAD']);
  git(['switch', '-qc', 'feature/ff']);
  git(['mv', 'feature.txt', 'renamed.txt']); file('renamed.txt', 'one\ntwo\nthree\n');
  git(['add', '.']); git(['commit', '-qm', 'rename'], '2026-01-22T12:00:00Z');
  file('binary.dat', Buffer.from([0, 1, 2])); git(['add', '.']); git(['commit', '-qm', 'binary'], '2026-01-23T12:00:00Z');
  git(['switch', '-q', 'main']); git(['merge', '--ff-only', '-q', 'feature/ff']);
  const mainline = git(['rev-parse', 'HEAD']);
  git(['switch', '-qc', 'feature/unmerged']);
  file('unmerged.txt', 'unmerged\n'); git(['add', '.']); git(['commit', '-qm', 'not landed'], '2026-02-22T12:00:00Z');
  const unmerged = git(['rev-parse', 'HEAD']);
  const events = [
    { id: 'fixture!1', targetBranch: 'main', mergedAt: '2026-01-31T16:00:00Z', before: beforeMerge, after: afterMerge },
    { id: 'fixture!2', targetBranch: 'main', mergedAt: '2026-02-15T12:00:00Z', before: afterMerge, after: afterSquash },
    { id: 'fixture!3', targetBranch: 'main', mergedAt: '2026-02-20T12:00:00Z', before: afterSquash, after: mainline },
  ];
  const cli = args => {
    const result = spawnSync(process.execPath, [toolkit, ...args], { cwd: repo, env, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    return { ...result, body: JSON.parse(result.stdout) };
  };
  assert.equal(cli(['init', '--yes']).status, 0);
  const eventFile = path.join(root, 'events.json'), inputFile = path.join(root, 'input.json');
  const input = { events: eventFile, startDate: '2026-02-01', endDate: '2026-02-28', timezone: 'Asia/Shanghai', targetBranch: 'main', mainlineRef: 'refs/heads/main', mainlineSha: mainline };
  const run = (selected, overrides = {}, cwd = repo) => {
    fs.writeFileSync(eventFile, JSON.stringify({ events: selected }));
    fs.writeFileSync(inputFile, JSON.stringify({ ...input, ...overrides }));
    return cli(['run', 'personal-work', 'merged-stats', '--input', inputFile, '--cwd', cwd]);
  };
  return { repo, git, run, events, mainline, unmerged, beforeMerge, afterMerge, afterSquash };
}

test('mainline landing metrics use merge-event time and verified first-parent intervals', t => {
  const help = spawnSync(process.execPath, [path.join(projectRoot, 'src/tools/personal-work/scripts/merged-stats.mjs'), '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr); assert.match(help.stdout, /Events JSON/);
  const f = fixture(t);
  const result = f.run(f.events);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const data = result.body.data;
  assert.equal(data.sourceCoverage, 'not-verified');
  assert.equal(data.metric, 'sum-of-selected-mainline-interval-diffs');
  assert.deepEqual(data.total, { added: 4, removed: 0, net: 4, binaryChanges: 1 });
  assert.equal(data.events[0].date, '2026-02-01');
  assert.deepEqual(data.events.map(event => event.added), [2, 1, 1]);
  assert.equal(data.events[2].binaryChanges, 1);
  assert.match(data.eventsSha256, /^[0-9a-f]{64}$/);
  assert.equal(data.mainlineSha, f.mainline);
  assert(!data.events.some(event => event.after === f.unmerged));
  const evidence = f.run(f.events, { evidence: true }).body.data;
  assert.equal(evidence.source, 'git.mainline');
  assert.equal(evidence.identity.mainlineSha, f.mainline);
  assert.deepEqual(evidence.period, { startDate: data.startDate, endDate: data.endDate, timezone: data.timezone, dateField: 'mergedAt' });
  assert.deepEqual(evidence.records, data.events);
  assert.deepEqual(evidence.total, data.total);
  assert.equal(evidence.eventsSha256, data.eventsSha256);
  assert.equal(evidence.sourceCoverage, 'not-verified');
  assert.equal(evidence.coverage.complete, false);
  assert(evidence.limitations.includes('event-source-not-verified'));
  assert.deepEqual(evidence.errors, []);
  assert(!Object.hasOwn(evidence, 'events'));
  const utc = f.run(f.events, { timezone: 'UTC' });
  assert.equal(utc.status, 0, utc.stdout);
  assert.deepEqual(utc.body.data.total, { added: 2, removed: 0, net: 2, binaryChanges: 1 });
});

test('mainline landing metrics cover the whole repository regardless of cwd and diff.relative', t => {
  const f = fixture(t);
  f.git(['switch', '-q', 'main']);
  const subdirectory = path.join(f.repo, 'nested');
  fs.mkdirSync(subdirectory);
  fs.writeFileSync(path.join(subdirectory, 'inside.txt'), 'new\n');
  fs.writeFileSync(path.join(f.repo, 'base.txt'), 'changed\n');
  f.git(['add', '.']);
  f.git(['commit', '-qm', 'inside and outside changes'], '2026-02-21T12:00:00Z');
  const mainlineSha = f.git(['rev-parse', 'HEAD']);
  const events = [{ id: 'fixture!4', targetBranch: 'main', mergedAt: '2026-02-21T12:00:00Z', before: f.mainline, after: mainlineSha }];
  for (const relative of ['false', 'true']) {
    f.git(['config', 'diff.relative', relative]);
    for (const cwd of [f.repo, subdirectory]) {
      const result = f.run(events, { mainlineSha }, cwd);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(result.body.data.total, { added: 2, removed: 1, net: 1, binaryChanges: 0 }, `diff.relative=${relative}, cwd=${cwd}`);
    }
  }
});

test('mainline landing metrics fail on overlapping, stale, foreign or unmerged evidence', t => {
  const f = fixture(t);
  const invalids = [
    [...f.events, { ...f.events[0], id: 'duplicate-interval' }],
    [f.events[0], { ...f.events[1], before: f.beforeMerge }],
    [{ ...f.events[0], id: 'unmerged', before: f.mainline, after: f.unmerged }],
    [{ ...f.events[0], targetBranch: 'other' }],
    [{ ...f.events[0], mergedAt: '2026-02-30T12:00:00Z' }],
    [f.events[0], f.events[0]],
  ];
  for (const events of invalids) {
    const result = f.run(events);
    assert.notEqual(result.status, 0, result.stdout);
    assert.equal(result.body.ok, false);
  }
  const mismatch = f.run(f.events, { mainlineRef: 'refs/heads/other' });
  assert.notEqual(mismatch.status, 0); assert.match(mismatch.body.stderr, /does not match target branch/);
  const next = f.git(['commit-tree', `${f.mainline}^{tree}`, '-p', f.mainline, '-m', 'mainline moved']);
  f.git(['update-ref', 'refs/heads/main', next, f.mainline]);
  const stale = f.run(f.events);
  assert.notEqual(stale.status, 0); assert.match(stale.body.stderr, /changed since the approved snapshot/);
});
