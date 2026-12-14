import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../cli/main.mjs';

test('generic development guidance works in a second project without an adapter', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'generic-project-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state.json');
  const call = (...args) => {
    const result = spawnSync(process.execPath, [path.join(projectRoot, 'toolkit'), '--state', state, ...args], {
      cwd: root, env: { ...process.env, HOME: root, BASH_ENV: '/dev/null' }, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(result.error, undefined);
    return { ...JSON.parse(result.stdout), status: result.status };
  };
  assert.equal(call('init', '--yes').status, 0);
  for (const id of ['code', 'api-test', 'development', 'git', 'mr', 'redmine', 'personal-work']) {
    const result = call('skill', id, '--json');
    assert.equal(result.status, 0, id);
    const index = result.data.content.indexOf('\n---\nname:');
    const body = result.data.content.slice(index);
    assert.match(body, new RegExp(`^\\n---\\nname: ${id}\\n`));
    assert.doesNotMatch(body, /fixture-project|example-corp|example-agent|example-server/i, id);
    assert.doesNotMatch(result.data.content.slice(0, index).replaceAll(projectRoot, '<toolkit-root>'), /fixture-project|example-corp|example-agent|example-server/i, id);
  }
  assert.equal(call('skill', 'example-app-project', '--json').error.code, 'NOT_FOUND');
  const source = path.join(root, 'main.cpp'); fs.writeFileSync(source, 'int main() {}\n');
  const build = path.join(root, 'build'); fs.mkdirSync(build);
  fs.writeFileSync(path.join(build, 'compile_commands.json'), JSON.stringify([{ directory: root, file: source, command: 'touch MUST_NOT_RUN' }]));
  const input = path.join(root, 'lookup.json'); fs.writeFileSync(input, JSON.stringify({ source, root: build }));
  const result = call('run', 'code', 'find-compile-db', '--input', input);
  assert.equal(result.status, 0); assert.deepEqual(result.data, [path.join(build, 'compile_commands.json')]);
  assert(!fs.existsSync(path.join(root, 'MUST_NOT_RUN')));
});

test('independent project modules remain isolated and grouped actions retain their own effects', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'project-adapters-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state.json');
  const call = (...args) => {
    const result = spawnSync(process.execPath, [path.join(projectRoot, 'toolkit'), '--state', state, ...args], {
      cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(result.error, undefined);
    return { status: result.status, ...JSON.parse(result.stdout) };
  };
  const action = effect => ({ description: 'fixture', program: 'node', args: ['-e', 'process.stdout.write("ok")'],
    parameters: {}, effect, output: 'text', exitCodes: { '0': 'ok' }, commands: [], environment: [], timeoutMs: 10000 });
  function adapter(id, requires = []) {
    const folder = path.join(root, id);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'SKILL.md'), `# ${id} rules\n`);
    fs.writeFileSync(path.join(folder, 'tool.json'), JSON.stringify({
      version: 1, id, description: 'project fixture', skill: 'SKILL.md', resources: ['SKILL.md'],
      requires, manualOnly: false, actions: { query: action('read'), publish: action('remote-write') },
    }));
    assert.equal(call('add', folder).status, 0);
    assert.equal(call('skill', id, '--json').error.code, 'UNAVAILABLE');
    const digest = call('info', id, '--json').data.digest;
    assert.equal(call('enable', id, '--trust', digest).status, 0);
    return folder;
  }
  assert.equal(call('init', '--yes').status, 0);
  const alpha = adapter('project-alpha');
  adapter('project-beta', ['code']);
  assert.match(call('skill', 'project-alpha', '--json').data.content, /project-alpha rules/);
  assert.match(call('skill', 'project-beta', '--json').data.content, /project-beta rules/);
  const read = call('run', 'project-alpha', 'query', '--dry-run').data;
  const write = call('run', 'project-alpha', 'publish', '--dry-run').data;
  assert.equal(read.requiresConfirmation, false);
  assert.equal(write.requiresConfirmation, true);
  assert.equal(write.effect, 'remote-write');
  assert.equal(call('run', 'project-alpha', 'publish').error.code, 'CONFIRMATION');

  fs.appendFileSync(path.join(alpha, 'SKILL.md'), 'changed\n');
  assert.equal(call('skill', 'project-alpha', '--json').error.code, 'UNAVAILABLE');
  assert.match(call('skill', 'project-beta', '--json').data.content, /project-beta rules/);
  const preview = call('run', 'project-beta', 'publish', '--dry-run').data;
  assert.equal(preview.dependencies.code.digest, call('info', 'code', '--json').data.digest);
  assert.equal(call('disable', 'code').error.code, 'DEPENDENCY');
  assert.equal(call('disable', 'project-beta').status, 0);
  assert.equal(call('disable', 'code').status, 0);
  assert.equal(call('enable', 'project-beta', '--trust', preview.toolDigest).error.code, 'DEPENDENCY');
  assert.equal(call('skill', 'git', 'commit', '--json').status, 0);
});
