import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../cli/main.mjs';
import { loadTool } from '../core/registry.mjs';
import { prepare } from '../core/run.mjs';

test('flattened built-ins remain available but invalidate old action previews', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-layout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const previous = path.join(root, 'old-tools');
  fs.cpSync(path.join(projectRoot, 'src/tools'), previous, { recursive: true });
  const state = { version: 2, tools: {} };
  for (const id of fs.readdirSync(previous)) {
    const folder = path.join(previous, id), manifest = path.join(folder, 'tool.json');
    const definition = JSON.parse(fs.readFileSync(manifest));
    const nested = path.join(folder, id); fs.mkdirSync(nested);
    for (const name of fs.readdirSync(folder)) {
      if (name !== id && name !== 'tool.json' && name !== 'package.json') fs.renameSync(path.join(folder, name), path.join(nested, name));
    }
    const oldScripts = {
      git: { 'scripts/branch': 'references/rebase/scripts/branch' },
      code: { 'scripts/compile-db.py': 'references/cpp/scripts/compile-db.py' },
      mr: { 'scripts/publish.py': 'references/review/scripts/publish.py', 'scripts/compare-refs.sh': 'references/description/scripts/compare-refs.sh' },
    }[id] ?? {};
    for (const [current, old] of Object.entries(oldScripts)) {
      fs.mkdirSync(path.dirname(path.join(nested, old)), { recursive: true });
      fs.renameSync(path.join(nested, current), path.join(nested, old));
    }
    const previousPath = name => `${id}/${oldScripts[name] ?? name}`;
    definition.skill = previousPath(definition.skill);
    definition.resources = definition.resources.map(name => name === 'package.json' ? name : previousPath(name));
    for (const entry of Object.values(definition.entries ?? {})) entry.resource = previousPath(entry.resource);
    for (const action of Object.values(definition.actions)) if (action.script) action.script = previousPath(action.script);
    fs.writeFileSync(manifest, JSON.stringify(definition, null, 2) + '\n');
    state.tools[id] = { source: 'builtin', enabled: true, digest: loadTool(folder).digest };
  }
  state.tools['plan-review'].enabled = false;
  delete state.tools['personal-work'];
  const stateFile = path.join(root, 'state.json'); fs.writeFileSync(stateFile, JSON.stringify(state));
  const before = fs.readFileSync(stateFile);
  const call = (...args) => {
    const result = spawnSync(process.execPath, [path.join(projectRoot, 'toolkit'), '--state', stateFile, ...args, '--json'], { cwd: root, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    return { status: result.status, body: JSON.parse(result.stdout) };
  };
  const listed = call('list'); assert.equal(listed.status, 0);
  for (const tool of listed.body.data.tools) {
    if (tool.registered && tool.enabled) {
      assert.equal(tool.available, true, tool.id);
      assert.equal(tool.reason, null, tool.id);
    }
  }
  assert.equal(listed.body.data.tools.find(tool => tool.id === 'plan-review').enabled, false);
  assert.equal(listed.body.data.tools.find(tool => tool.id === 'personal-work').registered, false);
  assert.equal(call('enable', 'git', '--trust', 'a'.repeat(64)).body.error.code, 'TRUST');
  assert.deepEqual(fs.readFileSync(stateFile), before);

  const old = { ...loadTool(path.join(previous, 'git')), source: 'builtin' };
  const preview = prepare(old, 'rebase-abort', {}, root);
  const current = call('run', 'git', 'rebase-abort', '--dry-run');
  assert.equal(current.status, 0);
  assert.notEqual(current.body.data.confirmation, preview.confirmation);
  assert.equal(call('run', 'git', 'rebase-abort', '--confirm', preview.confirmation).body.error.code, 'CONFIRMATION');
  assert.equal(call('resource', 'git', 'git/references/rebase.md').body.error.code, 'RESOURCE');
  for (const [id, previous, current] of [
    ['git', 'references/rebase/guide.md', 'references/rebase.md'],
    ['code', 'references/cpp/references/style.md', 'references/cpp/style.md'],
    ['mr', 'references/review/references/script-usage.md', 'references/review/script-usage.md'],
  ]) {
    const resource = call('resource', id, current);
    assert.equal(resource.status, 0);
    assert.deepEqual(call('resource', id, previous).body.data, resource.body.data);
  }
  assert.equal(call('resource', 'git', 'references/unknown/guide.md').body.error.code, 'RESOURCE');
  assert.equal(call('resource', 'code', 'references/cpp/references/../style.md').body.error.code, 'PATH');
  assert.equal(call('resource', 'git', 'references/rebase/scripts/branch').body.error.code, 'RESOURCE');
  assert.equal(call('resource', 'git', 'scripts/branch').status, 0);
});

test('moving an unchanged tool root does not change its content digest', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-root-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = path.join(projectRoot, 'src/tools/git');
  const copy = path.join(root, 'git'); fs.cpSync(original, copy, { recursive: true });
  assert.equal(loadTool(copy).digest, loadTool(original).digest);
  const old = prepare({ ...loadTool(copy), source: 'builtin' }, 'rebase-abort', {}, root);
  const current = prepare({ ...loadTool(original), source: 'builtin' }, 'rebase-abort', {}, root);
  assert.notEqual(old.confirmation, current.confirmation);
});
