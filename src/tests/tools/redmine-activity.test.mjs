import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { projectRoot } from '../../cli/main.mjs';

const toolkit = path.join(projectRoot, 'toolkit');

test('Redmine activity reports partial assignment scope and filters in the requested time zone', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-redmine-activity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const issues = [
    { id: 11, subject: 'current', assigned_to: { id: 7 }, journals: [
      { user: { id: 7 }, created_on: '2026-01-31T15:59:59Z', notes: 'outside-before' },
      { user: { id: 7 }, created_on: '2026-01-31T16:00:00Z', notes: 'included-boundary' },
      { user: { id: 7 }, created_on: '2026-02-01T02:00:00+02:00', notes: 'included-offset' },
      { user: { id: 8 }, created_on: '2026-02-01T12:00:00Z', notes: 'other-user' },
    ] },
    { id: 99, subject: 'reassigned', assigned_to: { id: 8 }, journals: [
      { user: { id: 7 }, created_on: '2026-02-01T12:00:00Z', notes: 'past-assignee' },
    ] },
  ];
  const requests = [];
  let issuePage;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push(url);
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/issues.json') {
      const found = issues.filter(issue => String(issue.assigned_to.id) === url.searchParams.get('assigned_to_id'));
      const offset = Number(url.searchParams.get('offset'));
      return res.end(JSON.stringify(issuePage?.(offset) ?? { issues: found, total_count: found.length, offset }));
    }
    const match = url.pathname.match(/^\/issues\/(\d+)\.json$/);
    if (match) return res.end(JSON.stringify({ issue: issues.find(issue => issue.id === Number(match[1])) }));
    if (url.pathname === '/issue_statuses.json') return res.end(JSON.stringify({ issue_statuses: [] }));
    if (url.pathname === '/projects.json') return res.end(JSON.stringify({ projects: [], total_count: 0 }));
    res.writeHead(404); return res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = {
    ...process.env, HOME: root, TOOLKIT_STATE: path.join(root, 'state.json'),
    REDMINE_BASE_URL: `http://127.0.0.1:${server.address().port}`, REDMINE_API_KEY: 'fixture',
  };
  const init = spawnSync(process.execPath, [toolkit, 'init', '--yes'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stdout + init.stderr);
  async function query(input, resource = 'activity-log') {
    const file = path.join(root, 'input.json'); fs.writeFileSync(file, JSON.stringify({ resource, ...input }));
    const child = spawn(process.execPath, [toolkit, 'run', 'redmine', 'read', '--input', file], { cwd: root, env });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [status] = await once(child, 'close');
    return { status, body: JSON.parse(stdout), stderr };
  }

  const input = { userId: 7, startDate: '2026-02-01', timezone: 'Asia/Shanghai' };
  const result = await query(input);
  assert.equal(result.status, 0, JSON.stringify(result));
  assert.match(result.body.stdout, /currently assigned to user 7/);
  assert.match(result.body.stdout, /Full history is not guaranteed/);
  assert.match(result.body.stdout, /Timezone: Asia\/Shanghai/);
  assert.match(result.body.stdout, /2026-02-01: 00:00:00 .*\[2026-01-31T16:00:00Z\] comment: included-boundary/);
  assert.match(result.body.stdout, /2026-02-01: 08:00:00 .*\[2026-02-01T02:00:00\+02:00\] comment: included-offset/);
  assert(!result.body.stdout.includes('outside-before'));
  assert(!result.body.stdout.includes('other-user'));
  assert(!result.body.stdout.includes('past-assignee'));
  const issueQuery = requests.find(url => url.pathname === '/issues.json');
  assert.equal(issueQuery.searchParams.get('assigned_to_id'), '7');
  assert.equal(issueQuery.searchParams.get('updated_on'), '>=2026-01-30');
  assert(!requests.some(url => url.pathname === '/issues/99.json'));

  const empty = await query({ ...input, startDate: '2026-02-02' });
  assert.equal(empty.status, 0, JSON.stringify(empty));
  assert.match(empty.body.stdout, /No activities found in the queried current-assignee scope/);
  assert.match(empty.body.stdout, /Full history is not guaranteed/);
  issues[0].journals = [
    { user: { id: 7 }, created_on: '2026-01-31T09:59:59Z', notes: 'before-east' },
    { user: { id: 7 }, created_on: '2026-01-31T10:00:00Z', notes: 'east-boundary' },
    { user: { id: 7 }, created_on: '2026-02-01T11:59:59Z', notes: 'before-west' },
    { user: { id: 7 }, created_on: '2026-02-01T12:00:00Z', notes: 'west-boundary' },
  ];
  const east = await query({ ...input, timezone: 'Pacific/Kiritimati' });
  assert.equal(east.status, 0, JSON.stringify(east));
  assert(!east.body.stdout.includes('before-east')); assert(east.body.stdout.includes('east-boundary'));
  const west = await query({ ...input, timezone: 'Etc/GMT+12' });
  assert.equal(west.status, 0, JSON.stringify(west));
  assert(!west.body.stdout.includes('before-west')); assert(west.body.stdout.includes('west-boundary'));
  // Daylight saving starts on March 8: the local day lasts 23 hours.
  const day = { ...input, startDate: '2026-03-08', endDate: '2026-03-08', timezone: 'America/New_York' };
  issues[0].journals = [
    { user: { id: 7 }, created_on: '2026-03-08T05:00:00Z', notes: 'first-second' },
    { user: { id: 7 }, created_on: '2026-03-09T03:59:59Z', notes: 'last-second' },
    { user: { id: 7 }, created_on: '2026-03-09T04:00:00Z', notes: 'next-day' },
  ];
  const period = input => query(input, 'activity-summary');
  const before = requests.length;
  assert.notEqual((await period(input)).status, 0);
  assert.equal(requests.length, before);
  const bounded = await query(day);
  assert.equal(bounded.status, 0);
  assert.match(bounded.body.stdout, /first-second/);
  assert.match(bounded.body.stdout, /last-second/);
  assert.doesNotMatch(bounded.body.stdout, /next-day/);
  for (const invalid of [
    { ...input, endDate: '2026-01-31' },
    { ...input, endDate: '2026-02-29' },
    { ...input, timezone: 'Invalid/Zone' },
    { ...input, startDate: '2026-02-30' },
  ]) {
    const count = requests.length;
    const error = await query(invalid);
    assert.notEqual(error.status, 0);
    assert.match(error.body.stderr, /Invalid --(?:timezone|start-date|end-date)/);
    assert.equal(requests.length, count);
  }
  // The server may return fewer items than requested while still having another page.
  const second = { id: 104, user: { id: 7 }, created_on: '2026-03-08T14:00:00Z', notes: 'second-page' };
  issues.push({ id: 12, subject: 'later updates', assigned_to: { id: 7 }, journals: [second] });
  issues[0].journals.forEach((journal, i) => { journal.id = 101 + i; });
  issues[0].journals[0].details = [{ name: 'description', old_value: 'private-text' }, { name: 'status_id', new_value: '2' }];
  issuePage = offset => ({ offset, total_count: 2, issues: [{ id: 11 + offset }] });
  const structured = await period(day);
  assert.equal(structured.status, 0, JSON.stringify(structured.body));
  const { data } = structured.body;
  assert.equal(data.source, 'redmine.activity');
  assert.deepEqual(data.identity, { userId: 7 });
  assert.deepEqual(data.period, { startDate: day.startDate, endDate: day.endDate, timezone: day.timezone, dateField: 'created_on' });
  assert.deepEqual(data.coverage, { scope: 'visible-current-assignee', complete: true });
  assert(data.limitations.includes('reassigned-issues-may-be-missing'));
  assert.deepEqual(data.errors, []);
  assert.deepEqual(data.records.map(record => record.journalId), [101, 104, 102]);
  assert.equal(data.records[0].date, day.startDate);
  assert.equal(data.records[0].createdOn, '2026-03-08T05:00:00Z');
  assert.deepEqual(data.records[0].fields, ['description', 'status_id']);
  assert(!JSON.stringify(data).includes('private-text'));
  const none = await period({ ...day, startDate: '2026-03-10', endDate: '2026-03-10' });
  assert.deepEqual(none.body.data.records, []);
  assert.deepEqual(none.body.data.limitations, data.limitations);
  second.id = 101;
  const duplicate = await period(day);
  assert.equal(duplicate.body.ok, false);
  assert.match(duplicate.body.data.errors[0], /duplicate/i);
  second.id = 104;
  const paged = await query(day);
  assert.equal(paged.status, 0);
  assert.match(paged.body.stdout, /second-page/);
  assert.deepEqual(requests.filter(url => url.pathname === '/issues.json').slice(-2)
    .map(url => url.searchParams.get('offset')), ['0', '1']);
  issuePage = () => ({ offset: 0, total_count: 1, issues: [{ id: 99 }] });
  const reassigned = await period(day);
  assert.equal(reassigned.body.data.coverage.complete, false);
  assert.deepEqual(reassigned.body.data.records, []);
  assert.match(reassigned.body.data.errors[0], /Assignment changed/);
  await t.test('reply-period selects full replies by author across assignments and pages', async () => {
    const notes = '  ' + '多行回复'.repeat(20) + '\n\n* 保留原文\n';
    issues[1].journals = [
      { ...second, id: 201, notes },
      { ...second, id: 202, notes: 'other-user', user: { id: 8 } },
      { ...second, id: 203, notes: 'private', private_notes: true },
      { ...second, id: 204, notes: '   ' },
      { ...second, id: 205, notes: null, details: [{ name: 'status_id' }] },
    ];
    issuePage = offset => ({ offset, total_count: 2, issues: [{ id: offset ? 99 : 11 }] });
    const start = requests.length;
    const { status, body: { data } } = await query(day, 'author-replies');
    assert.equal(status, 0);
    assert.equal(data.source, 'redmine.reply');
    assert.deepEqual(data.coverage, { scope: 'visible-updated-by-user', complete: true });
    assert.deepEqual(data.records.map(r => r.notes), ['first-second', notes, 'last-second']);
    assert.equal(data.records[1].issueId, 99);
    assert.equal(data.records[1].notesTruncated, false);
    const pages = requests.slice(start).filter(url => url.pathname === '/issues.json');
    assert.deepEqual(pages.map(url => url.searchParams.get('offset')), ['0', '1']);
    for (const { searchParams } of pages) {
      assert.equal(searchParams.get('updated_by'), '7');
      assert.equal(searchParams.has('assigned_to_id'), false);
      assert.equal(searchParams.get('status_id'), '*');
    }
    issues[1].journals = [issues[1].journals[1]];
    const failed = await query(day, 'author-replies');
    assert.equal(failed.body.data.coverage.complete, false);
    assert.match(failed.body.data.error, /updated_by/);
    assert(!JSON.stringify(failed.body.data).includes('other-user'));
  });
  issuePage = () => ({ offset: 0, total_count: 2, issues: [{ id: 12 }, { id: 404 }] });
  second.notes = 'x'.repeat(64) + 'hidden-suffix';
  const failed = await period(day);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.data.coverage.complete, false);
  assert.deepEqual(failed.body.data.records.map(row => row.journalId), [104]);
  assert.equal(failed.body.data.records[0].notesTruncated, true);
  assert(!JSON.stringify(failed.body.data).includes('hidden-suffix'));
  assert.match(failed.body.data.errors[0], /Incomplete activity detail/);
  const incompleteDetail = await query(day);
  assert.equal(incompleteDetail.body.complete, false);
  assert.match(incompleteDetail.body.stderr, /Incomplete activity detail/);
  for (const second of [[], [{ id: 11 }]]) {
    issuePage = offset => ({ offset, total_count: 2, issues: offset ? second : [{ id: 11 }] });
    const incomplete = await query(day);
    assert.equal(incomplete.body.complete, false);
    assert.match(incomplete.body.stderr, /pagination|duplicate/i);
  }
  issuePage = undefined;
  for (const created_on of ['2026-02-01T00:00:00', '2026-02-30T00:00:00Z']) {
    issues[0].journals = [{ user: { id: 7 }, created_on, notes: 'invalid' }];
    const invalidTimestamp = await query(input);
    assert.notEqual(invalidTimestamp.status, 0);
    assert.match(invalidTimestamp.body.stderr, /created_on.*ISO timestamp with offset/);
  }
});
