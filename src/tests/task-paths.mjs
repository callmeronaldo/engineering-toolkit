// Opt-in offline CLI measurements. This replays prescribed paths, not model decisions.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const baseline = process.argv.includes('--baseline');
const linked = process.argv.includes('--linked');
assert(!(linked && baseline), 'The linked workflow uses current period evidence');
const toolkit = path.resolve(import.meta.dirname, '../../toolkit');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-paths-'));
const cwd = path.join(root, 'repo');
const issue = { id: 17, subject: 'Export timeout', status: { name: 'Open' }, assigned_to: { id: 7 },
  journals: [{ id: 31, user: { id: 7 }, created_on: '2026-02-02T09:00:00Z', notes: 'Reproduced timeout' }] };
const responses = {
  '/users/current.json': { user: { id: 7, login: 'fixture' } },
  '/time_entries.json': { total_count: 1, offset: 0, time_entries: [
    { id: 5, issue: { id: 17 }, user: { id: 7 }, spent_on: '2026-02-02', hours: 2.5 }] },
  '/issues.json': { total_count: 1, offset: 0, issues: [{ id: 17 }] },
  '/issues/17.json': { issue }, '/projects.json': { projects: [], total_count: 0 },
  '/issue_statuses.json': { issue_statuses: [] }, '/enumerations/issue_priorities.json': { issue_priorities: [] },
};
const requests = [];
const server = http.createServer((req, res) => {
  const endpoint = new URL(req.url, 'http://localhost').pathname;
  requests.push(req.method);
  const data = responses[endpoint];
  res.writeHead(data && req.method === 'GET' ? 200 : 400, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env = { HOME: root, PATH: `${root}:${process.env.PATH}`, TOOLKIT_STATE: path.join(root, 'state.json'),
    GIT_CONFIG_NOSYSTEM: '1', REDMINE_BASE_URL: `http://127.0.0.1:${server.address().port}` };
  const url = 'https://gitlab.example.invalid/group/project/-/merge_requests/7';
  const refs = { base_sha: 'a'.repeat(40), start_sha: 'a'.repeat(40), head_sha: 'b'.repeat(40) };
  const mr = { web_url: url, iid: 7, project_id: 2, diff_refs: refs, title: 'Update docs' };
  fs.writeFileSync(path.join(root, 'glab'), `#!/bin/sh
[ "$1:$2:$3:$4:$5" = api:--hostname:gitlab.example.invalid:--method:GET ] || exit 1
case "$8" in
  */merge_requests/7) echo '${JSON.stringify(mr)}' ;;
  */notes[?]per_page=100) echo '[{"id":31,"body":"Check the example"}]' ;;
  */commits[?]per_page=100|*/discussions[?]per_page=100) echo '[]' ;;
  *) exit 1 ;;
esac\n`, { mode: 0o700 });
  fs.mkdirSync(cwd);
  const exec = promisify(execFile);
  await exec('git', ['init', '-q'], { cwd, env });
  fs.writeFileSync(path.join(cwd, 'CHANGELOG.md'), 'Document export timeout\n');
  const cli = async (...args) => (await exec(process.execPath, [toolkit, ...args], { cwd, env })).stdout;
  await cli('init', '--yes');
  if (process.argv.includes('--adapter')) {
    const dir = path.join(root, 'adapter');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '# Unrelated project\n');
    fs.writeFileSync(path.join(dir, 'tool.json'), JSON.stringify({ version: 1, id: 'fixture-project', description: 'fixture',
      skill: 'SKILL.md', resources: ['SKILL.md'], manualOnly: false, requires: [], actions: {} }));
    await cli('add', dir);
    const { digest } = JSON.parse(await cli('info', 'fixture-project', '--json')).data;
    await cli('enable', 'fixture-project', '--trust', digest);
  }
  let calls = 0, bytes = 0;
  async function measure(...args) {
    const output = await cli(...args);
    bytes += Buffer.byteLength(output);
    calls++;
    return output;
  }
  function report(task) {
    console.log(`${task}\t${calls}\t${bytes}`);
    calls = bytes = 0;
  }
  async function contract(id, ...actions) {
    const text = await measure('info', id, ...actions);
    for (const action of actions) assert(text.includes(`${action}:`), action);
  }
  async function run(id, name, input = {}) {
    const file = path.join(root, 'input.json');
    fs.writeFileSync(file, JSON.stringify(input));
    const response = JSON.parse(await measure('run', id, name, '--input', file));
    assert(response.ok && response.complete, name);
    return response.data ?? response.stdout;
  }
  async function guide(id, entry) {
    if (!baseline) return measure('skill', id, entry);
    await measure('skill', id);
    return measure('resource', id, `references/${entry}.md`);
  }
  await guide('git', 'commit');
  await contract('git', 'status');
  assert.match(await run('git', 'status'), /\?\? CHANGELOG.md/);
  report('commit-message');

  await measure('skill', 'redmine');
  await contract('redmine', 'read.issue');
  const detail = await run('redmine', 'read', { resource: 'issue', issueId: 17 });
  assert.match(detail, /Export timeout[\s\S]*status: Open/);
  report('issue');

  await guide('mr', 'review');
  await measure('skill', 'gitlab', 'query');
  if (baseline) await measure('resource', 'mr', 'references/review/script-usage.md');
  await contract('gitlab', 'mr-collect', 'mr-snapshot');
  const review = await run('gitlab', 'mr-collect', { url });
  assert(review.ok && review.data.complete);
  assert.equal(review.data.comments[0].body, 'Check the example');
  const current = await run('gitlab', 'mr-snapshot', { url });
  assert.deepEqual(current.data.snapshot, review.data.snapshot);
  assert.equal(current.data.snapshot.head_sha, refs.head_sha);
  report('mr-evidence');

  const count = requests.length;
  assert.match(await measure('skill', 'api-test'), /仅设计用例时不连接环境或执行测试/);
  assert.equal(requests.length, count);
  report('api-design');

  await measure('skill', 'personal-work', 'timesheet');
  if (!linked) await measure('skill', 'redmine');
  const activity = baseline ? 'activity-log' : 'activity-summary';
  await contract('redmine', 'read.current-user', 'read.time-report', `read.${activity}`, ...(linked ? [] : ['read.issue']));
  assert.match(await run('redmine', 'read', { resource: 'current-user' }), /id: 7/);
  const period = { userId: 7, startDate: '2026-02-02', endDate: '2026-02-08' };
  const hours = await run('redmine', 'read', { resource: 'time-report', ...period });
  assert(hours.complete);
  assert.equal(hours.records.reduce((sum, row) => sum + row.hours, 0), 2.5);
  const events = await run('redmine', 'read', { resource: activity, ...period, timezone: 'UTC' });
  if (baseline) assert.match(events, /Reproduced timeout/);
  else {
    assert(events.coverage.complete);
    assert.equal(events.records[0].notes, 'Reproduced timeout');
  }
  if (linked) {
    // Same authorized account and unchanged synthetic issue; not a cross-task cache.
    assert.deepEqual(events.records.map(event => event.issueId), [17]);
    assert.match(detail, /Export timeout/);
    assert.equal(calls, 5);
  } else assert.match(await run('redmine', 'read', { resource: 'issue', issueId: 17 }), /Export timeout/);
  assert(requests.every(method => method === 'GET'));
  report(linked ? 'timesheet-after-issue' : 'timesheet');
} finally {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
}
