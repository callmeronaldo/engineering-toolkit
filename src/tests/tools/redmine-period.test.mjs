import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { projectRoot } from '../../cli/main.mjs';

const exec = promisify(execFile);

test('period queries verify inclusive dates, actual page sizes and coverage before reporting success', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redmine-period-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const period = { userId: 7, startDate: '2026-02-01', endDate: '2026-02-28' };
  const row = { id: 11, user: { id: 7 }, hours: 2.5, spent_on: period.startDate };
  const last = { ...row, id: 12, spent_on: period.endDate };
  const requests = [];
  let second = { time_entries: [last] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const query = Object.fromEntries(url.searchParams);
    requests.push(query);
    const offset = Number(query.offset);
    const page = offset ? second : { time_entries: [row] };
    res.writeHead(page ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ offset, total_count: 2, ...page }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const env = { HOME: cwd, PATH: process.env.PATH, TOOLKIT_STATE: path.join(cwd, 'state.json'),
    REDMINE_BASE_URL: `http://127.0.0.1:${server.address().port}` };
  const call = (...args) => exec(process.execPath, [path.join(projectRoot, 'toolkit'), ...args], { cwd, env });
  await call('init', '--yes');
  async function query(input, resource = 'time-report') {
    fs.writeFileSync(path.join(cwd, 'input.json'), JSON.stringify({ resource, ...input }));
    const result = await call('run', 'redmine', 'read', '--input', 'input.json').catch(error => error);
    const body = JSON.parse(result.stdout);
    assert.equal(body.ok, !result.code);
    return body;
  }
  for (const endDate of ['2026-02-29', '2026-01-30']) {
    assert.equal((await query({ ...period, endDate })).ok, false);
  }
  assert.equal(requests.length, 0);
  const { data } = await query(period);
  assert.equal(data.complete, true);
  assert.equal(data.totalCount, 2);
  assert.equal(data.source, 'redmine.time-entry');
  assert.deepEqual(data.identity, { userId: 7 });
  assert.deepEqual(data.period, { startDate: period.startDate, endDate: period.endDate, dateField: 'spent_on' });
  assert.deepEqual(data.coverage, { scope: 'visible-user-time-entries', complete: true });
  assert(data.limitations.includes('non-atomic-pagination'));
  assert.deepEqual(data.errors, []);
  assert.deepEqual(data.records.map(r => r.id), [11, 12]);
  assert.deepEqual(requests, ['0', '1'].map(offset => ({ user_id: '7', from: period.startDate, to: period.endDate, limit: '100', offset })));
  for (second of [null, { time_entries: [] }, { time_entries: [row] }, { time_entries: [last], total_count: 3 },
    { time_entries: [{ ...last, user: { id: 8 } }] }, { time_entries: [{ ...last, spent_on: '2026-03-01' }] }]) {
    const failed = await query(period);
    assert.equal(failed.complete, false);
    assert.equal(failed.data.complete, false);
    assert.equal(failed.data.coverage.complete, false);
    assert.deepEqual(failed.data.errors, [failed.data.error]);
    assert.deepEqual(failed.data.records.map(r => r.id), [11]);
  }
  const text = await query({ ...period, limit: 1, offset: 0 }, 'time-entries');
  assert.match(text.stdout, /Time Entry 11/);
  assert.equal(requests.at(-1).to, period.endDate);
});
