import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../../cli/main.mjs';

const toolkit = path.join(projectRoot, 'toolkit');
const HOST = 'gitlab.example.test';
const MR_URL = `https://${HOST}/group/project/-/merge_requests/7`;
const REFS = { base_sha: 'a'.repeat(40), start_sha: 'b'.repeat(40), head_sha: 'c'.repeat(40) };
const sha256 = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

function makeFixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-mr-desc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const statePath = path.join(root, 'fake-state.json');
  const logPath = path.join(root, 'calls.log');
  const defaultState = {
    mr: {
      id: 42,
      project_id: 12,
      iid: 7,
      web_url: MR_URL,
      title: 'Refine retry handling',
      description: 'Old description',
      state: 'opened',
      diff_refs: { ...REFS },
    },
    strip_trailing_lf: false,
    alter_get_readback: false,
    move_head_on_put: false,
    fail_put_http: null,
    mutate_file_on_get: null,
    ...overrides,
  };
  fs.writeFileSync(statePath, JSON.stringify(defaultState));

  const fakeGlab = path.join(root, 'glab');
  fs.writeFileSync(fakeGlab, `#!/usr/bin/env python3
import json, os, sys
from pathlib import Path

args = sys.argv[1:]
method = args[args.index("--method") + 1]
host = args[args.index("--hostname") + 1]
endpoint = args[args.index("--output") + 2]
assert host == "${HOST}"

state_file = Path(os.environ["FAKE_GL_STATE"])
state = json.loads(state_file.read_text(encoding="utf-8"))
with open(os.environ["FAKE_GL_LOG"], "a", encoding="utf-8") as log:
    log.write(f"{method} {endpoint}\\n")

def save():
    state_file.write_text(json.dumps(state), encoding="utf-8")

if method == "PUT":
    assert args[-2:] == ["--input", "-"]
    payload = json.load(sys.stdin)
    assert set(payload.keys()) == {"description"}, f"unexpected keys: {payload.keys()}"
    if state.get("fail_put_http"):
        sys.stderr.write(f"secret-token HTTP {state['fail_put_http']}\\n")
        sys.exit(1)
    desc = payload["description"]
    if state.get("strip_trailing_lf"):
        desc = desc.rstrip("\\n")
    state["mr"]["description"] = desc
    if state.get("move_head_on_put"):
        state["mr"]["diff_refs"]["head_sha"] = "d" * 40
    save()
    print(json.dumps(state["mr"]))
    sys.exit(0)

if state.get("mutate_file_on_get"):
    Path(state["mutate_file_on_get"]).write_text("Changed mid-flight", encoding="utf-8")
    state["mutate_file_on_get"] = None
    save()

mr = json.loads(json.dumps(state["mr"]))
if state.get("alter_get_readback") and mr["description"] != "Old description":
    mr["description"] = "Concurrent edit by another user"
print(json.dumps(mr))
`, { mode: 0o700 });

  const tkState = path.join(root, 'toolkit-state.json');
  const env = {
    ...process.env,
    PATH: `${root}${path.delimiter}${process.env.PATH}`,
    TOOLKIT_STATE: tkState,
    FAKE_GL_STATE: statePath,
    FAKE_GL_LOG: logPath,
    PYTHONDONTWRITEBYTECODE: '1',
  };

  function cli(args) {
    const res = spawnSync(process.execPath, [toolkit, ...args], { cwd: root, env, encoding: 'utf8' });
    assert.equal(res.error, undefined);
    return { ...res, json: JSON.parse(res.stdout) };
  }

  assert.equal(cli(['init', '--yes']).status, 0);

  function writeFile(name, content) {
    const file = path.join(root, name);
    fs.writeFileSync(file, content, 'utf8');
    return file;
  }

  function runConfirmed(inputObj) {
    const inputFile = writeFile(`req-${Math.random().toString(36).slice(2)}.json`, JSON.stringify(inputObj));
    const preview = cli(['run', 'mr', 'update-description', '--input', inputFile, '--cwd', root, '--dry-run']);
    assert.equal(preview.status, 0, preview.stdout);
    const exec = cli([
      'run', 'mr', 'update-description', '--input', inputFile, '--cwd', root,
      '--confirm', preview.json.data.confirmation,
    ]);
    return { preview, exec, inputFile };
  }

  function calls() {
    return fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean) : [];
  }

  function updateState(patch) {
    const cur = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    Object.assign(cur, patch);
    fs.writeFileSync(statePath, JSON.stringify(cur));
  }

  return { root, cli, writeFile, runConfirmed, calls, updateState };
}

test('gitlab mr-snapshot returns description_sha256 and mr update-description updates with read-back', t => {
  const f = makeFixture(t);
  const snapFile = f.writeFile('snap.json', JSON.stringify({ url: MR_URL }));
  const snap = f.cli(['run', 'gitlab', 'mr-snapshot', '--input', snapFile, '--cwd', f.root]);
  assert.equal(snap.status, 0, snap.stdout);
  assert.equal(snap.json.data.data.description_sha256, sha256('Old description'));

  const descFile = f.writeFile('new.md', '## 问题与原因\n修复空指针异常。');
  const reqFile = f.writeFile('update.json', JSON.stringify({
    url: MR_URL,
    descriptionFile: descFile,
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedStartSha: REFS.start_sha,
    expectedState: 'opened',
    projectId: 12,
    expectedDescriptionSha256: snap.json.data.data.description_sha256,
  }));

  const preview = f.cli(['run', 'mr', 'update-description', '--input', reqFile, '--cwd', f.root, '--dry-run']);
  assert.equal(preview.status, 0);
  assert.equal(preview.json.data.effect, 'remote-write');
  assert.equal(preview.json.data.files.descriptionFile.sha256, sha256('## 问题与原因\n修复空指针异常。'));

  const denied = f.cli(['run', 'mr', 'update-description', '--input', reqFile, '--cwd', f.root]);
  assert.equal(denied.status, 2);
  assert.equal(denied.json.error.code, 'CONFIRMATION');

  const updated = f.cli([
    'run', 'mr', 'update-description', '--input', reqFile, '--cwd', f.root,
    '--confirm', preview.json.data.confirmation,
  ]);
  assert.equal(updated.status, 0, updated.stdout);
  const data = updated.json.data.data;
  assert.equal(data.updated, true);
  assert.equal(data.unchanged, false);
  assert.equal(data.trailing_lf_removed, false);
  assert.equal(data.description_sha256, sha256('## 问题与原因\n修复空指针异常。'));
  assert.equal(f.calls().filter(line => line.startsWith('PUT ')).length, 1);
  assert(f.calls().filter(line => line.startsWith('GET ')).length >= 3);
});

test('mr update-description skips PUT when unchanged and accepts trailing LF normalization only', t => {
  const f = makeFixture(t, { strip_trailing_lf: true });
  const sameFile = f.writeFile('same.md', 'Old description');
  const same = f.runConfirmed({
    url: MR_URL,
    descriptionFile: sameFile,
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedDescriptionSha256: sha256('Old description'),
  });
  assert.equal(same.exec.status, 0, same.exec.stdout);
  assert.equal(same.exec.json.data.data.updated, false);
  assert.equal(same.exec.json.data.data.unchanged, true);
  assert.equal(f.calls().filter(line => line.startsWith('PUT ')).length, 0);

  const lfFile = f.writeFile('lf.md', 'Updated body\n\n');
  const lf = f.runConfirmed({
    url: MR_URL,
    descriptionFile: lfFile,
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedDescriptionSha256: sha256('Old description'),
  });
  assert.equal(lf.exec.status, 0, lf.exec.stdout);
  assert.equal(lf.exec.json.data.data.updated, true);
  assert.equal(lf.exec.json.data.data.trailing_lf_removed, true);
  assert.equal(lf.exec.json.data.data.description_sha256, sha256('Updated body'));
});

test('mr update-description blocks stale description, snapshot, state, quick actions, and mid-flight tamper', t => {
  const f = makeFixture(t);
  const descFile = f.writeFile('desc.md', 'Updated description');

  const staleDesc = f.runConfirmed({
    url: MR_URL,
    descriptionFile: descFile,
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedDescriptionSha256: sha256('Different description'),
  });
  assert.equal(staleDesc.exec.status, 1);
  assert.equal(staleDesc.exec.json.data.error.code, 'description_changed');

  const staleHead = f.runConfirmed({
    url: MR_URL,
    descriptionFile: descFile,
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: 'f'.repeat(40),
    expectedDescriptionSha256: sha256('Old description'),
  });
  assert.equal(staleHead.exec.status, 1);
  assert.equal(staleHead.exec.json.data.error.code, 'snapshot_changed');

  const wrongState = f.runConfirmed({
    url: MR_URL,
    descriptionFile: descFile,
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedState: 'merged',
    expectedDescriptionSha256: sha256('Old description'),
  });
  assert.equal(wrongState.exec.status, 1);
  assert.equal(wrongState.exec.json.data.error.code, 'state_changed');

  const quickAction = f.runConfirmed({
    url: MR_URL,
    descriptionFile: f.writeFile('qa.md', 'Summary\n/merge\n'),
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedDescriptionSha256: sha256('Old description'),
  });
  assert.equal(quickAction.exec.status, 1);
  assert.equal(quickAction.exec.json.data.error.code, 'invalid_input');

  const tamperFile = f.writeFile('tamper.md', 'Approved text');
  f.updateState({ mutate_file_on_get: tamperFile });
  const tampered = f.runConfirmed({
    url: MR_URL,
    descriptionFile: tamperFile,
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedDescriptionSha256: sha256('Old description'),
  });
  assert.equal(tampered.exec.status, 1);
  assert.equal(tampered.exec.json.data.error.code, 'invalid_input');

  assert.equal(f.calls().filter(line => line.startsWith('PUT ')).length, 0);
});

test('mr update-description reports update_uncertain on read-back mismatch, head drift or PUT failure', t => {
  const f1 = makeFixture(t, { alter_get_readback: true });
  const mismatch = f1.runConfirmed({
    url: MR_URL,
    descriptionFile: f1.writeFile('d1.md', 'Approved body'),
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedDescriptionSha256: sha256('Old description'),
  });
  assert.equal(mismatch.exec.status, 1);
  assert.equal(mismatch.exec.json.data.error.code, 'update_uncertain');
  assert.equal(mismatch.exec.json.data.error.cause, 'readback_mismatch');
  assert.equal(f1.calls().filter(line => line.startsWith('PUT ')).length, 1);

  const f2 = makeFixture(t, { move_head_on_put: true });
  const drifted = f2.runConfirmed({
    url: MR_URL,
    descriptionFile: f2.writeFile('d2.md', 'Approved body'),
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedDescriptionSha256: sha256('Old description'),
  });
  assert.equal(drifted.exec.status, 1);
  assert.equal(drifted.exec.json.data.error.code, 'update_uncertain');
  assert.equal(drifted.exec.json.data.error.cause, 'snapshot_changed');

  const f3 = makeFixture(t, { fail_put_http: 500 });
  const failed = f3.runConfirmed({
    url: MR_URL,
    descriptionFile: f3.writeFile('d3.md', 'Approved body'),
    expectedBaseSha: REFS.base_sha,
    expectedHeadSha: REFS.head_sha,
    expectedDescriptionSha256: sha256('Old description'),
  });
  assert.equal(failed.exec.status, 1);
  assert.equal(failed.exec.json.data.error.code, 'update_uncertain');
  assert.equal(failed.exec.json.data.error.cause, 'glab_failed');
  assert(!JSON.stringify(failed.exec.json).includes('secret-token'));
});
