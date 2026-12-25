import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const script = path.resolve(import.meta.dirname, '../../tools/gitlab/scripts/mr-list.py');

function fixture(t, body, status = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-mr-list-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const args = path.join(dir, 'args.txt');
  const glab = path.join(dir, 'glab');
  fs.writeFileSync(glab, `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(args)}\nprintf '%s' ${JSON.stringify(body)}\nexit ${status}\n`, { mode: 0o755 });
  const run = extra => spawnSync('python3', [script, '--repo', 'https://gitlab.example/group/project', ...extra],
    { env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` }, encoding: 'utf8' });
  return { run, args };
}

test('mr-list keeps glab output by default and projects requested fields', t => {
  const items = [{ iid: 7, title: 'Fix export', state: 'opened', description: 'long text' }];
  const { run, args } = fixture(t, JSON.stringify(items));
  const full = run([]);
  assert.equal(full.status, 0, full.stderr);
  assert.deepEqual(JSON.parse(full.stdout), items);
  assert.match(fs.readFileSync(args, 'utf8'), /--output\njson/);
  const limited = run(['--fields', 'iid,title']);
  assert.equal(limited.status, 0, limited.stderr);
  assert.deepEqual(JSON.parse(limited.stdout), [{ iid: 7, title: 'Fix export' }]);
  const bad = run(['--fields', ' , ']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /fields/);
  const unknown = run(['--fields', 'iid,titel']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown fields: titel/);
});

test('mr-list propagates glab failures and invalid JSON', t => {
  const failing = fixture(t, '', 2);
  const result = failing.run([]);
  assert.equal(result.status, 2);
  const invalid = fixture(t, 'not-json');
  const bad = invalid.run([]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /invalid JSON/);
});
