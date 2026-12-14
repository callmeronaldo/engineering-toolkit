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
    '/issues/17.json': { issue: { id: 17, subject: 'Fixture', attachments: [{ id: 9, filename: 'image.png', content_type: 'image/png' }] } },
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
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push(url);
    const endpoint = url.pathname.replace(/^\/redmine/, '');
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
  async function query(name, input) {
    fs.writeFileSync(path.join(root, 'input.json'), JSON.stringify(input));
    const result = await cli('run', 'redmine', name, '--input', 'input.json');
    return JSON.parse(result.stdout).stdout;
  }
  assert.match(await query('issue-get', { issueId: 17 }), /Fixture[\s\S]*image.png[\s\S]*ai_readable_image: true/);
  assert(requests.some(url => url.pathname === '/redmine/projects/demo/versions.json'));
  const issue = await query('issue-search', { q: 'term' });
  assert.match(issue, /Search hit/);
  assert.doesNotMatch(issue, /project_identifier/);
  assert.equal(requests.at(-1).searchParams.get('issues'), '1');
  assert.match(await query('wiki-search', { q: 'term', titlesOnly: 'true' }), /project_identifier: demo/);
  const params = requests.at(-1).searchParams;
  assert.equal(params.get('wiki_pages'), '1');
  assert.equal(params.get('titles_only'), '1');
  assert.match(await query('wiki-get', { projectIdentifier: 'demo', title: 'A B' }), /fixture content/);
  assert.match(await query('wiki-list', { projectIdentifier: 'demo' }), /Notes\n- version: 3/);
  const users = await query('user-search', { q: 'alex' });
  assert.match(users, /Alex[\s\S]*fallback/);
  assert.doesNotMatch(users, /Other/);
});
