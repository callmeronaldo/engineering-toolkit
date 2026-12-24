import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { plan } from '../../tools/archive/sources.mjs';
import { collect } from '../../tools/archive/collect.mjs';
import { record, collect as writeArchive } from '../../core/activity-archive.mjs';
import { index } from '../../core/archive-index.mjs';
import { projectRoot } from '../../cli/main.mjs';

test('archive plan validates source configuration and keeps declared order', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'chat.jsonl');
  fs.writeFileSync(input, '{}\n');
  const output = path.join(root, 'run');
  const planned = await plan({ instance: 'work', sources: [{ id: 'chat', type: 'file', path: input }] }, output);
  assert.equal(planned.instance, 'work');
  assert.equal(planned.output, path.join(fs.realpathSync(root), 'run'));
  assert.deepEqual(planned.sources, [{ id: 'chat', file: fs.realpathSync(input) }]);
  await assert.rejects(plan({ instance: 'work', sources: [{ id: 'chat', type: 'file', path: input }], extra: 1 }, output), /Unknown archive config field/);
  await assert.rejects(plan({ instance: 'work', sources: [
    { id: 'chat', type: 'file', path: input },
    { id: 'copy', type: 'file', path: input }
  ] }, output), /Duplicate input archive/);
  await assert.rejects(plan({ instance: 'work', sources: [
    { id: 'chat', type: 'file', path: input },
    { id: 'chat', type: 'file', path: input }
  ] }, output), /Invalid, reserved or duplicate source id/);
  await assert.rejects(plan({ instance: 'work', sources: [{ id: 'index', type: 'file', path: input }] }, output), /Invalid, reserved or duplicate source id/);
  await assert.rejects(plan({ instance: 'work', sources: [{ id: 'tickets', type: 'redmine', config: { instance: 'rm', projectIds: [1], userIds: [2], includeText: 'yes' } }] }, output), /includeText/);
  await assert.rejects(plan({ instance: 'work', sources: [{ id: 'unknown', type: 'unknown', config: {} }] }, output), /Unknown source type/);
  await assert.rejects(plan({ instance: 'work', sources: [{ id: 'sessions', type: 'pi', config: { instance: 'pi', roots: [root], projectRoots: [root] } }] }, output), /Output cannot be inside session root/);
  const alias = root + '/../' + path.basename(root);
  await assert.rejects(plan({ instance: 'work', sources: [{ id: 'sessions', type: 'pi', config: { instance: 'pi', roots: [root, alias], projectRoots: [root] } }] }, output), /Invalid roots/);
  await assert.rejects(plan({ instance: 'work', sources: [{ id: 'sessions', type: 'pi', config: { instance: 'pi', roots: [root], projectRoots: [root, alias] } }] }, output), /Invalid projectRoots/);
});

test('archive index propagates storage failure and removes staging directory', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-index-storage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceFile = path.join(root, 'source.jsonl');
  await writeArchive({
    source: 'other', instance: 'work', scope: {}, limitations: [],
    async collect(sink) {
      sink.add(record('other', 'work', 'item', '1', {
        project_ref: null, actor_id: null, occurred_at: null, refs: [], omissions: [], payload: {}
      }));
    }
  }, sourceFile);
  const originalWrite = fs.writeFileSync;
  fs.writeFileSync = () => { throw new Error('disk full'); };
  try {
    await assert.rejects(index({ instance: 'work', archives: [sourceFile] }, path.join(root, 'index.jsonl')), /disk full/);
  } finally {
    fs.writeFileSync = originalWrite;
  }
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('.history-index-')), []);
  assert.equal(fs.readFileSync(path.join(root, 'index.jsonl'), 'utf8'), '');
});

test('archive collect preserves source order and stops before indexing on fatal error', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-collect-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const makeSource = (id, fail = false) => ({
    source: 'other', instance: 'work', scope: {}, limitations: [],
    async collect(sink) {
      if (fail) throw new Error('fatal source failure');
      sink.add(record('other', 'work', 'item', id, {
        project_ref: null, actor_id: null, occurred_at: null, refs: [], omissions: [], payload: {}
      }));
    }
  });
  const run = await collect({
    instance: 'work', output: path.join(root, 'ok'),
    sources: [{ id: 'first', source: makeSource('1') }, { id: 'second', source: makeSource('2') }]
  });
  assert.equal(run.complete, true);
  assert.equal(run.records, 2);
  assert(fs.existsSync(path.join(root, 'ok', 'first.jsonl')));
  assert(fs.existsSync(path.join(root, 'ok', 'second.jsonl')));
  assert(fs.existsSync(path.join(root, 'ok', 'index.jsonl')));
  await assert.rejects(collect({
    instance: 'work', output: path.join(root, 'failed'),
    sources: [{ id: 'first', source: makeSource('1') }, { id: 'second', source: makeSource('2', true) }]
  }), /fatal source failure/);
  assert(fs.existsSync(path.join(root, 'failed', 'first.jsonl')));
  assert(!fs.existsSync(path.join(root, 'failed', 'index.jsonl')));
});

test('archive CLI rejects disabled sources and stale confirmation', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state.json');
  const toolkit = path.join(projectRoot, 'toolkit');
  const call = (...args) => spawnSync(process.execPath, [toolkit, ...args, '--state', state], { encoding: 'utf8' });
  assert.equal(call('init', '--yes').status, 0);
  const row = record('other', 'work', 'item', '1', {
    project_ref: null, actor_id: null, occurred_at: null, refs: [], omissions: [], payload: {}
  });
  const manifest = { schema_version: 1, kind: 'manifest', source: 'other', source_instance_id: 'work', scope: {},
    complete: true, records: 1, exact_duplicates: 0, errors: [], limitations: [], credential_filter: 'x' };
  const input = path.join(root, 'chat.jsonl');
  fs.writeFileSync(input, [row, manifest].map(JSON.stringify).join('\n') + '\n');
  const config = path.join(root, 'config.json');
  const writeConfig = value => { fs.writeFileSync(config, JSON.stringify(value)); return value; };
  const fileConfig = writeConfig({ instance: 'work', sources: [{ id: 'chat', type: 'file', path: input }] });
  const request = path.join(root, 'request.json');
  const output = path.join(root, 'run');
  fs.writeFileSync(request, JSON.stringify({ config, output }));
  const disabledUnrelated = call('disable', 'code');
  assert.equal(disabledUnrelated.status, 0);
  const preview = call('run', 'archive', 'collect', '--input', request, '--dry-run');
  assert.equal(preview.status, 0, preview.stdout);
  const confirmation = JSON.parse(preview.stdout).data.confirmation;
  const envPreview = spawnSync(process.execPath, [toolkit, 'run', 'archive', 'collect', '--input', request, '--dry-run', '--state', state],
    { encoding: 'utf8', env: { ...process.env, ARCHIVE_BINDING_TEST: 'one' } });
  assert.equal(envPreview.status, 0, envPreview.stdout);
  const envConfirm = spawnSync(process.execPath, [toolkit, 'run', 'archive', 'collect', '--input', request, '--confirm',
    JSON.parse(envPreview.stdout).data.confirmation, '--state', state], { encoding: 'utf8', env: { ...process.env, ARCHIVE_BINDING_TEST: 'two' } });
  assert.equal(envConfirm.status, 2, envConfirm.stdout);
  assert.match(envConfirm.stdout, /CONFIRMATION/);
  assert(!fs.existsSync(output));
  writeConfig({ ...fileConfig, instance: 'changed' });
  const stale = call('run', 'archive', 'collect', '--input', request, '--confirm', confirmation);
  assert.equal(stale.status, 2);
  assert.match(stale.stdout, /CONFIRMATION/);
  assert(!fs.existsSync(output));
  writeConfig(fileConfig);
  const inputText = [row, { ...manifest, complete: false, errors: [{ code: 'source-unavailable' }] }].map(JSON.stringify).join('\n') + '\n';
  fs.writeFileSync(input, inputText);
  const executed = call('run', 'archive', 'collect', '--input', request, '--confirm', confirmation);
  assert.equal(executed.status, 2, executed.stdout);
  assert.equal(fs.readFileSync(input, 'utf8'), inputText);
  const body = JSON.parse(executed.stdout);
  assert.equal(body.status, 'partial');
  assert.equal(body.data.complete, false);
  assert.equal(call('disable', 'redmine').status, 0);
  const blockedConfig = path.join(root, 'blocked.json');
  fs.writeFileSync(blockedConfig, JSON.stringify({ instance: 'work', sources: [
    { id: 'tickets', type: 'redmine', config: { instance: 'rm', projectIds: [1], userIds: [2] } }
  ] }));
  const blockedRequest = path.join(root, 'blocked-request.json');
  fs.writeFileSync(blockedRequest, JSON.stringify({ config: blockedConfig, output: path.join(root, 'blocked-run') }));
  const blocked = call('run', 'archive', 'collect', '--input', blockedRequest, '--dry-run');
  assert.equal(blocked.status, 2);
  assert.match(blocked.stdout, /UNAVAILABLE/);
  assert(!fs.existsSync(path.join(root, 'blocked-run')));
});

test('archive CLI binds selected source module digests', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-binding-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const copy = path.join(root, 'toolkit-copy');
  fs.cpSync(projectRoot, copy, {
    recursive: true,
    filter: source => !source.startsWith(path.join(projectRoot, '.git')) && !source.startsWith(path.join(projectRoot, '.local'))
  });
  const state = path.join(root, 'state.json');
  const toolkit = path.join(copy, 'toolkit');
  const call = (...args) => spawnSync(process.execPath, [toolkit, ...args, '--state', state], { encoding: 'utf8' });
  assert.equal(call('init', '--yes').status, 0);
  const config = path.join(root, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ instance: 'work', sources: [
    { id: 'tickets', type: 'redmine', config: { instance: 'rm', projectIds: [1], userIds: [2] } }
  ] }));
  const request = path.join(root, 'request.json');
  const output = path.join(root, 'run');
  fs.writeFileSync(request, JSON.stringify({ config, output }));
  const preview = call('run', 'archive', 'collect', '--input', request, '--dry-run');
  assert.equal(preview.status, 0, preview.stdout);
  const confirmation = JSON.parse(preview.stdout).data.confirmation;
  const module = path.join(copy, 'src/tools/redmine/source.mjs');
  fs.appendFileSync(module, '\n// changed source digest\n');
  const changed = call('run', 'archive', 'collect', '--input', request, '--confirm', confirmation);
  assert.equal(changed.status, 2, changed.stdout);
  assert.match(changed.stdout, /CONFIRMATION/);
  assert(!fs.existsSync(output));
});

test('archive guidance names the unified entry as default and keeps one contract source', () => {
  const read = file => fs.readFileSync(path.join(projectRoot, file), 'utf8');
  assert.match(read('src/skills/engineering-toolkit/SKILL.md'), /长期全历史活动归档与索引用 `archive`（默认统一入口）/);
  assert.match(read('src/tools/archive/SKILL.md'), /多来源或完整全历史归档默认使用本入口/);
  assert.match(read('src/tools/archive/references/collect.md'), /toolkit resource personal-work references\/activity-archive\.md/);
  assert.match(read('src/tools/archive/references/collect.md'), /未启用时直接阅读该文件/);
  assert.match(read('src/tools/personal-work/references/history.md'), /完整多来源归档优先使用 `toolkit skill archive`/);
  assert.match(read('docs/archive.md'), /以 \[Activity Archive v1\]\(.*activity-archive\.md\) 为唯一契约/);
});
