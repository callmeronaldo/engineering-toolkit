import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collect, record, validateActivity } from '../../core/activity-archive.mjs';

test('archive retains revisions and reports partial coverage', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-unit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, 'source.jsonl');
  const row = record('other', 'work', 'item', '1', {
    project_ref: null, actor_id: null, occurred_at: null, refs: [], omissions: [], payload: {}
  });
  validateActivity(row);
  const result = await collect({
    source: 'other', instance: 'work', scope: {}, limitations: [],
    async collect(sink) { sink.add(row); sink.add(row); sink.fail('unavailable'); }
  }, output);
  assert.equal(result.records, 1);
  assert.equal(result.exact_duplicates, 1);
  assert.equal(result.complete, false);
  assert.equal(fs.readFileSync(output, 'utf8').trim().split('\n').length, 2);
});
