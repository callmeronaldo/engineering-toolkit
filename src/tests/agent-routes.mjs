// Export prompts or score an explicit observation file. Never read agent sessions.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import suite from '../skills/engineering-toolkit/evals/evals.json' with { type: 'json' };

const routes = new Map([[8, 'code cpp'], [27, 'git commit'], [32, 'mr review'], [28, 'redmine'],
  [30, 'api-test'], [31, 'personal-work timesheet'], [7, 'code understanding']]);
const file = process.argv[2];
if (!file) {
  console.log(JSON.stringify([...routes.keys()].map(id => ({ id, prompt: suite.evals.find(item => item.id === id).prompt })), null, 2));
} else {
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(Array.isArray(rows) && rows.length === routes.size, 'Supply exactly one observation per prompt');
  const missed = [];
  for (const { id, route } of rows) {
    assert(routes.has(id) && (typeof route === 'string' || route === null), 'Unknown, duplicate or malformed observation');
    if (route !== routes.get(id)) missed.push(id);
    routes.delete(id);
  }
  console.log(JSON.stringify({ total: rows.length, matches: rows.length - missed.length, missed }));
}
