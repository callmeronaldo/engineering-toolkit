import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { projectRoot } from '../../cli/main.mjs';

test('Redmine reads preserve issue details, search filters, wiki paths and user fallback', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'redmine-read-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const responses = {
    '/issues/17.json': { issue: { id: 17, subject: 'Fixture',
      tracker: { id: 3, name: 'Bug' }, done_ratio: 0, plugin: { flag: false, password: 'private-value' },
      custom_fields: [{ id: 4, name: 'Component', multiple: true, value: ['UI', 'API'] },
        { id: 5, name: 'Branch', value: '' }, { id: 6, name: '测试类型', value: '功能测试' },
        { id: 7, name: 'Token type', value: 'private-value' }, { id: 8, name: 'Count', value: 0 },
        { id: 9, name: 'Enabled', value: false }, { id: 10, name: 'Unset', value: null },
        { id: 11, name: 'Note', value: 'one\ntwo' }, { id: 12, name: 'Missing' }],
      journals: [{ id: 13, notes: 'public note', details: [
        { property: 'attr', name: 'fixed_version_id', old_value: '2', new_value: '3' },
        { property: 'cf', name: '7', old_value: 'private-value', new_value: 'private-value' },
        { property: 'cf', name: '4', new_value: ['API'] },
      ] }, { id: 14, private_notes: true, notes: 'private note' }],
      attachments: [{ id: 9, filename: 'image.png', content_type: 'image/png',
        content_url: 'https://redmine.example.com/files/9?key=private-value' }] } },
    '/projects.json': { projects: [{ id: 1, identifier: 'demo' }], total_count: 1 },
    '/projects/demo/versions.json': { versions: [{ id: 2, name: 'Release' }] },
    '/issue_statuses.json': { issue_statuses: [{ id: 1, name: 'Open' }] },
    '/enumerations/issue_priorities.json': { issue_priorities: [] },
    '/search.json': { results: [{ title: 'Search hit', id: 7, url: '/projects/demo/wiki/Notes', datetime: '2026-01-01' }] },
    '/projects/demo/wiki/A%20B.json': { wiki_page: { title: 'A B', text: 'fixture content' } },
    '/projects/demo/wiki/index.json': { wiki_pages: [{ title: 'Notes', version: 3 }] },
    '/time_entries.json': { time_entries: [{ user: { id: 2, name: 'Alex' } }, { user: { id: 3, name: 'Other' } }] },
  };
  const requests = [];
  const writes = [];
  let saveReply = false;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push(url);
    const endpoint = url.pathname.replace(/^\/redmine/, '');
    if (req.method === 'PUT') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body);
      writes.push({ endpoint, payload });
      if (saveReply) responses['/issues/17.json'].issue.journals[0].notes = payload.journal.notes;
      res.writeHead(204); return res.end();
    }
    if (req.method === 'DELETE') {
      assert.equal(endpoint, '/issues/17.json');
      delete responses[endpoint];
      res.writeHead(204); return res.end();
    }
    const data = responses[endpoint];
    res.writeHead(endpoint === '/users.json' ? 403 : data ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data ?? {}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const env = { ...process.env, TOOLKIT_STATE: path.join(root, 'state.json'), REDMINE_API_KEY: 'fixture',
    REDMINE_BASE_URL: `http://127.0.0.1:${server.address().port}/redmine` };
  const cli = (...args) => promisify(execFile)(process.execPath, [path.join(projectRoot, 'toolkit'), ...args], { cwd: root, env });
  await cli('init', '--yes');
  async function query(resource, input) {
    fs.writeFileSync(path.join(root, 'input.json'), JSON.stringify({ ...input, resource }));
    const result = await cli('run', 'redmine', 'read', '--input', 'input.json');
    return JSON.parse(result.stdout).stdout;
  }
  const detail = await query('issue', { issueId: 17 });
  assert.match(detail, /Fixture[\s\S]*image.png[\s\S]*ai_readable_image: true/);
  for (const text of ['"tracker":{"id":3,"name":"Bug"}', '"done_ratio":0', '"flag":false',
    '4 Component: ["UI","API"] {"multiple":true}', '5 Branch: ""', '6 测试类型: "功能测试"',
    '7 Token type: [redacted]', '8 Count: 0', '9 Enabled: false', '10 Unset: null',
    '11 Note: "one\\ntwo"', '12 Missing: [missing]', 'https://redmine.example.com/files/9',
    'public note', '"old_value":"2"', '"old_label":"Release"', '"new_value":["API"]']) {
    assert(detail.includes(text), text);
  }
  assert.doesNotMatch(detail, /private-value|private note|\[object Object\]/);
  responses['/issues/18.json'] = responses['/issues/17.json'];
  const mismatch = await run('read', { resource: 'issue', issueId: 18 });
  assert.match(mismatch.stderr, /expected issue/);
  assert.equal(mismatch.stdout, '');
  const classify = classificationId => query('issue', { issueId: 17, classificationId });
  assert.deepEqual(JSON.parse(await classify(6)), { issueId: 17, trackerId: 3, id: 6, name: '测试类型', value: '功能测试' });
  await assert.rejects(classify(4));
  await assert.rejects(classify(7));
  assert(requests.some(url => url.pathname === '/redmine/projects/demo/versions.json'));
  const issue = await query('issue-search', { q: 'term' });
  assert.match(issue, /Search hit/);
  assert.doesNotMatch(issue, /project_identifier/);
  assert.equal(requests.at(-1).searchParams.get('issues'), '1');
  assert.match(await query('wiki-search', { q: 'term', titlesOnly: 'true' }), /project_identifier: demo/);
  const params = requests.at(-1).searchParams;
  assert.equal(params.get('wiki_pages'), '1');
  assert.equal(params.get('titles_only'), '1');
  assert.match(await query('wiki-page', { projectIdentifier: 'demo', title: 'A B' }), /fixture content/);
  assert.match(await query('wiki-pages', { projectIdentifier: 'demo' }), /Notes\n- version: 3/);
  const users = await query('user-search', { q: 'alex' });
  assert.match(users, /Alex[\s\S]*fallback/);
  assert.doesNotMatch(users, /Other/);

  async function run(action, input, ...flags) {
    fs.writeFileSync(path.join(root, 'input.json'), JSON.stringify(input));
    const result = await cli('run', 'redmine', action, '--input', 'input.json', ...flags).catch(e => e);
    const body = JSON.parse(result.stdout);
    assert.equal(body.ok, !result.code);
    return body;
  }
  const target = responses['/issues/17.json'].issue;
  const note = { user: { id: 7 }, created_on: '2026-01-01T16:00:00Z', notes: 'x'.repeat(90) };
  target.journals = [
    { ...note, id: 2 }, { ...note, id: 1, created_on: '2026-01-01T15:59:59Z' },
    { ...note, id: 3, private_notes: true }, { ...note, id: 4, notes: ' ' },
    { ...note, id: 5, user: { id: 8 } },
  ];
  const replies = { resource: 'issue-replies', issueId: 17, userId: 7, limit: 1 };
  const latest = (await run('read', replies)).data;
  assert.equal(latest.totalCount, 2);
  assert.equal(latest.hasMore, true);
  assert.deepEqual(latest.records.map(r => [r.journalId, r.notes]), [[2, note.notes]]);
  assert.equal(requests.at(-1).searchParams.get('include'), 'journals');
  const day = { startDate: '2026-01-02', endDate: '2026-01-02', timezone: 'Asia/Shanghai' };
  assert.equal((await run('read', { ...replies, ...day })).data.totalCount, 1);
  assert.equal((await run('read', { ...replies, journalId: 1 })).data.records[0].journalId, 1);
  await t.test('edit only the reviewed public reply of the current user and verify the saved journal', async () => {
    responses['/users/current.json'] = { user: { id: 7 } };
    const { journalId, notesSha256 } = latest.records[0];
    const edit = { resource: 'reply', issueId: 17, journalId, expectedNotesSha256: notesSha256, notes: '修订' };
    const preview = async input => (await run('update', input, '--dry-run')).data.confirmation;
    const confirm = async (input, digest) => run('update', input, '--confirm', digest ?? await preview(input));
    assert.equal((await run('update', edit)).error.code, 'CONFIRMATION');
    for (const patch of [{ journalId: 3 }, { journalId: 4 }, { journalId: 5 }, { journalId: 99 },
      { expectedNotesSha256: 'bad' }, { notes: ' ' }, { notes: note.notes }]) {
      assert.equal((await confirm({ ...edit, ...patch })).ok, false);
    }
    const digest = await preview(edit);
    target.journals[0].notes = 'Changed after review';
    assert.equal((await confirm(edit, digest)).ok, false);
    target.journals[0].notes = note.notes;
    assert.equal(writes.length, 0);
    assert.equal((await confirm(edit, digest)).outcome, 'unknown'); // 204 but no change
    assert.equal(writes.length, 1);

    saveReply = true;
    const file = { ...edit, notes: undefined, notesFile: 'edit.textile' };
    const notes = '*已修订*\n';
    fs.writeFileSync(path.join(root, file.notesFile), notes);
    const plan = await preview(file);
    fs.writeFileSync(path.join(root, file.notesFile), 'different');
    assert.equal((await confirm(file, plan)).error.code, 'CONFIRMATION');
    fs.writeFileSync(path.join(root, file.notesFile), notes);
    const result = await confirm(file, plan);
    assert.equal(result.data.journal_id, journalId);
    assert.equal(result.data.issue_id, 17);
    assert.equal(writes.length, 2);
    assert.deepEqual(writes.at(-1), { endpoint: '/journals/2.json', payload: { journal: { notes } } });
    assert.equal(target.journals.length, 5);
    assert.equal(target.journals[0].notes, notes);
  });
  target.relations = [{ id: 9, issue_id: 42, issue_to_id: 17, relation_type: 'blocks' }];
  target.parent = { id: 10 }; target.children = [{ id: 20 }];
  const links = await run('read', { resource: 'issue-relations', issueId: 17 });
  assert.deepEqual(links.data, { issueId: 17, parentId: 10, childIds: [20], relations: [{ id: 9, from: 42, to: 17, type: 'blocks' }] });
  const count = requests.length;
  for (const invalid of [{}, { resource: 'constructor' }, { resource: 'reply' }, { ...replies, notes: 'no' },
    { ...replies, startDate: day.startDate }]) assert.equal((await run('read', invalid)).ok, false);
  const download = await run('create', { resource: 'attachment-file', attachmentId: 9, output: 'a.png' }, '--dry-run');
  assert.equal(download.data.effect, 'local-write');
  assert(download.data.requiresConfirmation);
  target.updated_on = '2026-01-02T00:00:00Z';
  const removal = { resource: 'issue', issueId: 17, expectedSubject: 'Fixture', expectedUpdatedOn: target.updated_on };
  const plan = (await run('delete', removal, '--dry-run')).data;
  assert.equal(plan.effect, 'remote-write');
  assert.equal((await run('delete', removal)).error.code, 'CONFIRMATION');
  const confirm = () => run('delete', removal, '--confirm', plan.confirmation);
  assert.equal(requests.length, count);
  assert.equal((await confirm()).ok, false); // child issue
  target.children = []; target.subject = 'changed';
  assert.equal((await confirm()).ok, false);
  target.subject = 'Fixture';
  assert.deepEqual((await confirm()).data, { issueId: 17, deleted: true });
});
