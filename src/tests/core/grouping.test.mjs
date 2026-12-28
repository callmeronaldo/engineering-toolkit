import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../../cli/main.mjs';
import { loadTool } from '../../core/registry.mjs';
import { migrateBuiltinNames } from '../../core/state.mjs';

const groups = {
  git: ['git-commit', 'git-rebase'],
  gitlab: ['gitlab-query', 'gitlab-comment'],
  code: ['cpp-coding', 'code-review', 'code-understanding'],
  mr: ['mr-review', 'mr-comments', 'mr-description'],
  development: ['log-query'],
  'personal-work': ['timesheet', 'work-summary'],
};
const entry = (enabled = true, source = 'builtin') => ({ source, enabled, digest: 'a'.repeat(64) });

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-grouping-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state.json');
  const call = (...args) => {
    const result = spawnSync(process.execPath, [path.join(projectRoot, 'toolkit'), '--state', state, ...args, '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    assert.equal(result.error, undefined);
    return { ...result, body: JSON.parse(result.stdout) };
  };
  return { root, state, call, write: value => fs.writeFileSync(state, JSON.stringify(value) + '\n') };
}

test('each grouped registration is disabled and untrusted for every partial or mixed old state', () => {
  for (const [target, ids] of Object.entries(groups)) {
    const digest = loadTool(path.join(projectRoot, 'src/tools', target)).digest;
    for (let subset = 1; subset < (1 << ids.length); subset++) {
      const tools = { 'plan-review': entry(false) };
      for (const [i, id] of ids.entries()) if (subset & (1 << i)) tools[id] = entry(i % 2 === 0);
      const state = { version: 1, tools }, before = structuredClone(state);
      const result = migrateBuiltinNames(state);
      assert.deepEqual(state, before);
      assert.deepEqual(result.merged, [{ from: ids.filter((_, i) => subset & (1 << i)), to: target }]);
      assert.deepEqual(Object.keys(result.state.tools).sort(), [target, 'plan-review'].sort());
      assert.equal(result.state.tools[target].enabled, false);
      assert.notEqual(result.state.tools[target].digest, digest);
      assert.notEqual(result.state.tools[target].digest, entry().digest);
      assert.deepEqual(result.state.tools['plan-review'], entry(false));
      assert.deepEqual(migrateBuiltinNames(result.state), { state: result.state, renamed: [], merged: [] });
    }
    const existing = migrateBuiltinNames({ version: 1, tools: { [target]: entry(), [ids[0]]: entry() } });
    assert.equal(existing.state.tools[target].enabled, false);
    assert.notEqual(existing.state.tools[target].digest, entry().digest);
    assert.throws(() => migrateBuiltinNames({ version: 1, tools: { [target]: entry(true, '/external/target'), [ids[0]]: entry() } }), error => error.code === 'CONFLICT');
    const external = { version: 1, tools: { [ids[0]]: entry(false, '/external/old') } };
    assert.deepEqual(migrateBuiltinNames(external), { state: { ...external, version: 2 }, renamed: [], merged: [] });
  }
  assert.deepEqual(migrateBuiltinNames({ version: 1, tools: {} }).merged, []);
});

test('CLI migrates every group disabled; explicit enablement checks dependencies', t => {
  const f = fixture(t);
  const tools = { 'git-commit-message': entry(), 'git-rebase': entry(false), 'gitlab-query': entry(), 'gitlab-comment': entry(false),
    'code-understanding': entry(), 'code-review': entry(false), 'mr-comments-review': entry(), 'mr-description': entry(false),
    development: entry(), 'log-query': entry(false), timesheet: entry(), 'work-summary': entry(false), redmine: entry(false) };
  f.write({ version: 1, tools });
  const before = fs.readFileSync(f.state);
  const listed = f.call('list');
  assert.equal(listed.status, 1);
  for (const target of Object.keys(groups)) assert(listed.body.data.diagnostics.some(item => item.message.includes(`merged into ${target}`)), target);
  assert.deepEqual(fs.readFileSync(f.state), before);
  assert.equal(f.call('migrate-names').body.error.code, 'CONFIRMATION');
  assert.deepEqual(fs.readFileSync(f.state), before);
  const migration = f.call('migrate-names', '--yes');
  assert.equal(migration.status, 0, migration.stdout);
  assert.deepEqual(migration.body.data.merged.map(item => item.to), Object.keys(groups));
  const state = JSON.parse(fs.readFileSync(f.state));
  assert.deepEqual(Object.keys(state.tools).sort(), ['code', 'development', 'git', 'gitlab', 'mr', 'personal-work', 'redmine']);
  assert.deepEqual(state.tools.redmine, tools.redmine);
  for (const target of Object.keys(groups)) {
    assert.equal(state.tools[target].enabled, false);
    assert.equal(f.call('skill', target).body.error.code, 'UNAVAILABLE');
  }
  const bytes = fs.readFileSync(f.state), mtime = fs.statSync(f.state, { bigint: true }).mtimeNs;
  assert.deepEqual(f.call('migrate-names', '--yes').body.data.merged, []);
  assert.deepEqual(fs.readFileSync(f.state), bytes);
  assert.equal(fs.statSync(f.state, { bigint: true }).mtimeNs, mtime);
  assert.equal(f.call('enable', 'mr').body.error.code, 'DEPENDENCY');
  assert.equal(f.call('enable', 'gitlab').status, 0);
  assert.equal(f.call('enable', 'mr').status, 0);
  assert.equal(f.call('resource', 'mr', 'references/description.md').status, 0);
  assert.equal(f.call('run', 'mr', 'publish', '--dry-run').body.error.code, 'INPUT');
});

test('legacy development is unavailable until migrated even if log-query was absent', t => {
  const f = fixture(t);
  for (const enabled of [true, false]) {
    f.write({ version: 1, tools: { development: entry(enabled) } });
    assert.equal(f.call('skill', 'development').body.error.code, 'UNAVAILABLE');
    assert.equal(f.call('enable', 'development').body.error.code, 'DEPENDENCY');
    assert.equal(f.call('migrate-names', '--yes').status, 0);
    const state = JSON.parse(fs.readFileSync(f.state));
    assert.equal(state.version, 2);
    assert.equal(state.tools.development.enabled, false);
    assert.equal(f.call('enable', 'development').status, 0);
    assert.equal(f.call('skill', 'development', 'log-query').status, 0);
  }
});

test('personal work keeps summaries and Pi activity available without a global Redmine dependency', t => {
  const f = fixture(t);
  assert.equal(f.call('init', '--yes').status, 0);
  assert.equal(f.call('disable', 'redmine').status, 0);
  assert.equal(f.call('skill', 'personal-work', 'summary').status, 0);
  const info = f.call('info', 'personal-work').body.data;
  assert.deepEqual(info.requires, []);
  assert.equal(info.definition.actions['pi-activity'].effect, 'private-read');
  assert.equal(info.definition.actions['merged-stats'].effect, 'read');
});

test('external dependencies on any removed group member block migration without changing state', t => {
  const f = fixture(t);
  const folder = path.join(f.root, 'dependent'); fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'SKILL.md'), '# Fixture\n');
  for (const ids of Object.values(groups)) {
    for (const id of ids) {
      fs.writeFileSync(path.join(folder, 'tool.json'), JSON.stringify({ version: 1, id: 'dependent', description: 'fixture', skill: 'SKILL.md', resources: ['SKILL.md'], requires: [id], manualOnly: false, actions: {} }));
      f.write({ version: 1, tools: { [id]: entry(), dependent: { source: folder, enabled: true, digest: loadTool(folder).digest } } });
      const before = fs.readFileSync(f.state);
      assert.equal(f.call('migrate-names', '--yes').body.error.code, 'REGISTRY', id);
      assert.deepEqual(fs.readFileSync(f.state), before, id);
    }
  }
});

test('grouped action contracts preserve effect and disambiguate Git status', () => {
  const definitions = Object.fromEntries(Object.keys(groups).map(id => [id, loadTool(path.join(projectRoot, 'src/tools', id)).definition]));
  assert.deepEqual(Object.keys(definitions.git.actions), ['status', 'inspect', 'rebase-start', 'rebase-finish', 'rebase-status', 'rebase-abort']);
  assert.equal(definitions.git.actions.status.program, 'git');
  assert.equal(definitions.git.actions.inspect.effect, 'read');
  assert.equal(definitions.git.actions['rebase-status'].effect, 'read');
  for (const name of ['rebase-start', 'rebase-finish', 'rebase-abort']) assert.equal(definitions.git.actions[name].effect, 'execute');
  assert.equal(definitions.gitlab.actions['mr-list'].effect, 'read');
  assert.equal(definitions.gitlab.actions.comment.effect, 'remote-write');
  assert.equal(definitions.code.actions['find-compile-db'].effect, 'read');
  assert.equal(definitions.mr.actions['compare-refs'].effect, 'read');
  assert.equal(definitions.mr.actions['update-description'].effect, 'remote-write');
  assert.equal(definitions.mr.actions['record-approval'].effect, 'local-write');
  assert.equal(definitions.mr.actions.publish.effect, 'remote-write');
  assert.deepEqual(definitions.mr.requires, ['gitlab']);
});
