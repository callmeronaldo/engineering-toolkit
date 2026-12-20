import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collect, record, validateActivity, validateManifest, outputArchive } from '../../core/activity-archive.mjs';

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

test('archive validates index manifests, protects identity fields, and returns add results', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-contract-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifest = { schema_version: 1, kind: 'manifest', source: 'index', source_instance_id: 'work', scope: {},
    complete: true, records: 0, exact_duplicates: 0, errors: [], limitations: [], credential_filter: 'x' };
  assert.equal(validateManifest(manifest, { records: 0, identities: new Set(), conversations: new Set() }), manifest);
  const multi = { ...manifest, records: 2 };
  assert.equal(validateManifest(multi, {
    records: 2, identities: new Set([JSON.stringify(['a', 'work']), JSON.stringify(['b', 'work'])]), conversations: new Set()
  }), multi);
  const row = record('other', 'work', 'item', '1', {
    source: 'overridden', schema_version: 99, kind: 'other',
    project_ref: null, actor_id: null, occurred_at: null, refs: [], omissions: [], payload: {}
  });
  assert.equal(row.source, 'other');
  assert.equal(row.schema_version, 1);
  assert.equal(row.kind, 'activity');
  validateActivity(row);
  assert.throws(() => validateActivity({ ...row, extra: true }), /Invalid activity fields/);
  const archive = outputArchive(path.join(root, 'items.jsonl'), 'other', 'work', {}, []);
  assert.equal(archive.add(row), true);
  assert.equal(archive.add(row), false);
  assert.throws(() => archive.add({ ...row, source: 'invalid' }));
  const other = record('different', 'work', 'item', '2', {
    project_ref: null, actor_id: null, occurred_at: null, refs: [], omissions: [], payload: {}
  });
  assert.throws(() => archive.add(other), /source identity mismatch/);
  assert.throws(() => archive.fail(''));
  assert.doesNotThrow(() => archive.fail('valid-failure'));
  archive.abort();
});

test('archive keeps stable activity ids across revisions and rejects overwrite or storage failure', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-write-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = { project_ref: null, actor_id: null, occurred_at: null, refs: [], omissions: [], payload: { value: 1 } };
  const first = record('other', 'work', 'item', '1', base);
  const revised = record('other', 'work', 'item', '1', { ...base, payload: { value: 2 } });
  assert.equal(first.activity_id, revised.activity_id);
  assert.notEqual(first.revision, revised.revision);

  const emptyFile = path.join(root, 'empty.jsonl');
  const empty = await collect({
    source: 'other', instance: 'work', scope: {}, limitations: [],
    async collect() {}
  }, emptyFile);
  assert.equal(empty.complete, true);
  assert.equal(empty.records, 0);
  const emptyLines = fs.readFileSync(emptyFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(emptyLines.length, 1);
  assert.equal(emptyLines[0].kind, 'manifest');
  assert.throws(() => outputArchive(emptyFile, 'other', 'work', {}, []), /EEXIST/);

  const failedFile = path.join(root, 'failed.jsonl');
  const originalWrite = fs.writeFileSync;
  fs.writeFileSync = () => { throw new Error('disk full'); };
  try {
    await assert.rejects(collect({
      source: 'other', instance: 'work', scope: {}, limitations: [],
      async collect(sink) { sink.add(first); }
    }, failedFile), /disk full/);
  } finally {
    fs.writeFileSync = originalWrite;
  }
  assert.equal(fs.readFileSync(failedFile, 'utf8'), '');
});
