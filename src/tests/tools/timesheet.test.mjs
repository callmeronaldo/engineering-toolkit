import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../../cli/main.mjs';

const read = relative => fs.readFileSync(path.join(projectRoot, relative), 'utf8');

test('timesheet starts collection without requiring targets and preserves authorization boundaries', () => {
  const guide = read('src/tools/personal-work/references/timesheet.md');
  const entry = read('src/skills/engineering-toolkit/SKILL.md');
  const action = JSON.parse(read('src/tools/personal-work/tool.json')).actions['pi-activity'];
  assert.match(guide, /先收集证据和已登记工时/);
  assert.match(guide, /目标未知时不虚构目标或小时数/);
  assert.match(guide, /用户指定或排除的来源、项目和日期优先/);
  assert.match(guide, /显式启动 `\/skill:toolkit-personal-work-timesheet`/);
  assert.match(guide, /用户未指定时间时默认收集上周/);
  assert.match(guide, /用户明确要求只查看指引时，不采集/);
  assert.match(guide, /单个来源不可用[\s\S]*继续其他来源/);
  assert.match(guide, /登记前核对完整批次并复用本轮已有的明确批准，未批准时先展示并等待确认/);
  assert.match(guide, /其他人、其他时段或工时写入/);
  assert.match(guide, /预览摘要不等于授权/);
  assert.match(entry, /用户排除来源或只查看指引时不得采集/);
  assert.match(entry, /授权按 timesheet 指引在统计期内只读收集列明的本人来源/);
  assert.match(entry, /列明来源和统计期之外的访问仍需明确授权/);
  assert.match(guide, /列明来源和统计期之外的访问仍需明确授权/);
  assert.match(guide, /不含仅选择父模块/);
  assert.match(guide, /已登记或目标项目明确提供的只读 `dingtalk` 能力/);
  assert.match(guide, /写入前必须用 `toolkit resource personal-work references\/timesheet\/registration.md`/);
  assert.doesNotMatch(guide, /toolkit run redmine (?!read\b)/);
  for (const resource of ['current-user', 'time-report', 'activity-summary', 'issue']) {
    assert(guide.includes(`"resource":"${resource}"`), resource);
  }
  const registration = read('src/tools/personal-work/references/timesheet/registration.md');
  assert.match(registration, /"resource":"time-report"[\s\S]*"resource":"time-entry"[\s\S]*toolkit run redmine create[^\n]*--dry-run[\s\S]*--confirm <digest>/);
  assert.match(registration, /data\.time_entry\.id[\s\S]*不自动重发[\s\S]*回读验证后/);
  assert.equal(action.effect, 'private-read');
  assert.equal(action.parameters.root.required, false);
  assert.deepEqual(action.parameters.layout.enum, ['grouped', 'flat']);
});

test('Pi activity keeps preview-bound private reads through the toolkit', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'timesheet-cli-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const env = {PATH: process.env.PATH, HOME: root, LANG: 'C.UTF-8', TOOLKIT_STATE: path.join(root, 'state.json')};
  const call = args => {
    const result = spawnSync(process.execPath, [path.join(projectRoot, 'toolkit'), ...args], {cwd: root, env, encoding: 'utf8'});
    return {...result, body: JSON.parse(result.stdout)};
  };
  assert.equal(call(['init', '--yes']).status, 0);
  const sessions = path.join(root, 'sessions');
  fs.mkdirSync(sessions);
  fs.writeFileSync(path.join(sessions, 'fixture.jsonl'), [
    {type: 'session', id: 'fixture', timestamp: '2026-01-01T00:00:00Z'},
    {type: 'message', timestamp: '2026-01-01T01:00:00Z', message: {role: 'user', content: 'Review #123456'}},
  ].map(JSON.stringify).join('\n'));
  const input = path.join(root, 'request.json');
  const params = {start: '2026-01-01', end: '2026-01-01', root: sessions, timezone: 'UTC', layout: 'flat'};
  fs.writeFileSync(input, JSON.stringify(params));
  const args = ['run', 'personal-work', 'pi-activity', '--input', input];
  assert.equal(call(args).body.error.code, 'CONFIRMATION');
  const preview = call([...args, '--dry-run']);
  assert.equal(preview.body.data.effect, 'private-read');
  assert.equal(preview.body.data.requiresConfirmation, true);
  fs.writeFileSync(input, JSON.stringify({...params, end: '2026-01-02'}));
  assert.equal(call([...args, '--confirm', preview.body.data.confirmation]).body.error.code, 'CONFIRMATION');
  fs.writeFileSync(input, JSON.stringify(params));
  const result = call([...args, '--confirm', preview.body.data.confirmation]);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(result.body.data.coverage.layout, 'flat');
  assert.deepEqual(result.body.data.days[0].sessions[0].prompts, ['Review #123456']);
  fs.writeFileSync(input, JSON.stringify({ ...params, evidence: true }));
  assert.equal(call([...args, '--confirm', preview.body.data.confirmation]).body.error.code, 'CONFIRMATION');
  const next = call([...args, '--dry-run']).body.data;
  assert.equal(next.effect, 'private-read');
  const { data } = call([...args, '--confirm', next.confirmation]).body;
  assert.equal(data.source, 'pi.activity');
  assert.deepEqual(data.period, { startDate: params.start, endDate: params.end, timezone: 'UTC', dateField: 'timestamp' });
  assert.deepEqual(data.identity, { role: 'user' });
  assert.deepEqual(data.records, result.body.data.days[0].sessions);
  assert.equal(data.coverage.complete, true);
  assert.deepEqual(data.errors, []);
  assert(data.limitations.includes('identity-not-verified'));
  assert(!Object.hasOwn(data, 'days'));
});

test('Pi activity binds the detected scope before reading, without guessing a missing location', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'timesheet-auto-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const env = {PATH: process.env.PATH, HOME: root, LANG: 'C.UTF-8', TOOLKIT_STATE: path.join(root, 'state.json')};
  const params = {start: '2026-01-01', end: '2026-01-01', timezone: 'UTC'};
  const args = ['run', 'personal-work', 'pi-activity', '--input', '-'];
  function call(argv, extra = {}, input = params) {
    const result = spawnSync(process.execPath, [path.join(projectRoot, 'toolkit'), ...argv], {
      cwd: root, env: {...env, ...extra}, input: JSON.stringify(input), encoding: 'utf8',
    });
    assert.equal(result.error, undefined);
    return JSON.parse(result.stdout);
  }
  function session(folder, text) {
    const file = path.join(folder, 'fixture.jsonl');
    fs.mkdirSync(folder, {recursive: true});
    fs.writeFileSync(file, [
      {type: 'session', id: text, timestamp: '2026-01-01T00:00:00Z'},
      {type: 'message', timestamp: '2026-01-01T01:00:00Z', message: {role: 'user', content: text}},
    ].map(JSON.stringify).join('\n'));
    return file;
  }
  const scope = plan => Object.fromEntries(['--root', '--layout'].map(key => [key, plan.args[plan.args.indexOf(key) + 1]]));
  assert.equal(call(['init', '--yes']).ok, true);
  const grouped = path.join(root, '.pi', 'agent', 'sessions');
  const main = {PI_SESSION_FILE: session(path.join(grouped, '--work--'), 'primary work')};
  session(path.join(grouped, '--other--'), 'secondary work');
  const flat = path.join(root, 'custom');
  const custom = {PI_SESSION_FILE: session(flat, 'custom work')};
  assert.equal(call([...args, '--dry-run']).error.code, 'SESSION_SCOPE');
  const link = path.join(flat, 'linked.jsonl');
  fs.symlinkSync(main.PI_SESSION_FILE, link);
  assert.equal(call([...args, '--dry-run'], {PI_SESSION_FILE: link}).error.code, 'SESSION_SCOPE');
  assert.equal(call([...args, '--dry-run'], custom, {...params, layout: 'grouped'}).error.code, 'SESSION_SCOPE');
  assert.deepEqual(scope(call([...args, '--dry-run'], custom).data), {'--root': flat, '--layout': 'flat'});
  assert.deepEqual(scope(call([...args, '--dry-run'], main, {...params, root: flat, layout: 'flat'}).data), {'--root': flat, '--layout': 'flat'});
  const preview = call([...args, '--dry-run'], main).data;
  assert.deepEqual(scope(preview), {'--root': grouped, '--layout': 'grouped'});
  assert.equal(call(args, main).error.code, 'CONFIRMATION');
  const run = [...args, '--confirm', preview.confirmation];
  assert.equal(call(run, custom).error.code, 'CONFIRMATION');
  const result = call(run, main);
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.days[0].sessions.flatMap(item => item.prompts).sort(), ['primary work', 'secondary work']);
});

test('Pi activity supports flat session directories without leaking likely credentials or nested forks', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'timesheet-fixture-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const script = path.join(projectRoot, 'src/tools/personal-work/scripts/pi-activity.py');
  const message = content => ({type: 'message', timestamp: '2026-01-01T12:00:00Z', message: {role: 'user', content}});
  const secrets = ['fixture-ak-123', 'fixture-admin-pass', 'fixture-late-pass', 'fixture-url-value'];
  const rows = [
    {type: 'session', id: 'fixture', timestamp: '2025-12-01T00:00:00Z', cwd: '/work/fixture'},
    message('Review #123456'),
    message(`排查 #123456，访问ak=${secrets[0]}`),
    message(`使用 administrator/${secrets[1]} 检查环境`),
    message(`${'long text '.repeat(20)}密码为 ${secrets[2]}`),
    message(`Inspect https://example.invalid/fixture?value=${secrets[3]}`),
    {type: 'message', timestamp: '2026-01-02T00:00:00Z', message: {role: 'user', content: 'outside-period'}},
  ];
  fs.writeFileSync(path.join(root, 'session.jsonl'), rows.map(JSON.stringify).join('\n'));
  const forks = path.join(root, 'forks');
  fs.mkdirSync(forks);
  fs.writeFileSync(path.join(forks, 'nested.jsonl'), [rows[0], message('nested-fork')].map(JSON.stringify).join('\n'));
  const args = ['-B', script, '--start', '2026-01-01', '--end', '2026-01-01', '--root', root, '--timezone', 'UTC', '--layout', 'flat', '--max-text', '20'];
  const result = spawnSync('python3', args, {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.coverage.layout, 'flat');
  assert.equal(data.coverage.complete, false);
  assert.equal(data.coverage.redacted_messages, secrets.length);
  assert.equal(data.session_count, 1);
  assert.deepEqual(data.days[0].sessions[0].prompts, [
    'Review #123456',
    ...secrets.map(() => '[可能包含凭据的请求已省略]'),
  ]);
  for (const secret of secrets) assert(!result.stdout.includes(secret));
  assert(!result.stdout.includes('outside-period'));
  assert(!result.stdout.includes('nested-fork'));
  fs.appendFileSync(path.join(root, 'session.jsonl'), '\n{bad json');
  const evidence = spawnSync('python3', [...args, '--evidence'], { encoding: 'utf8' });
  assert.equal(evidence.status, 0, evidence.stderr);
  const partial = JSON.parse(evidence.stdout);
  assert.equal(partial.coverage.complete, false);
  assert.equal(partial.coverage.redacted_messages, secrets.length);
  assert.equal(partial.errors.length, 1);
  assert.deepEqual(partial.records, data.days[0].sessions);
  for (const secret of [...secrets, 'nested-fork', 'outside-period']) assert(!evidence.stdout.includes(secret));
  fs.unlinkSync(path.join(root, 'session.jsonl'));
  const empty = spawnSync('python3', args, {encoding: 'utf8'});
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(JSON.parse(empty.stdout).session_count, 0);
  assert(!empty.stdout.includes('nested-fork'));
});
