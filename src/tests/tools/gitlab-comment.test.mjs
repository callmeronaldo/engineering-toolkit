import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../../cli/main.mjs';

const toolkit = path.join(projectRoot, 'toolkit');
const HOST = 'gitlab.example.test';
const MR_URL = `https://${HOST}/group/sub/project/-/merge_requests/7`;
const ISSUE_URL = `https://${HOST}/group/sub/project/-/issues/19`;
const REFS = { base_sha: 'a'.repeat(40), start_sha: 'b'.repeat(40), head_sha: 'c'.repeat(40) };

function makeFixture(t, initialState = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-gl-comment-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const statePath = path.join(root, 'fake-state.json');
  const logPath = path.join(root, 'calls.log');
  const defaultState = {
    mr: {
      id: 42,
      project_id: 12,
      iid: 7,
      web_url: MR_URL,
      state: 'opened',
      description: 'Existing MR description',
      diff_refs: { ...REFS },
    },
    issue: {
      id: 99,
      project_id: 12,
      iid: 19,
      web_url: ISSUE_URL,
      state: 'opened',
      confidential: false,
    },
    project: {
      id: 12,
      visibility: 'private',
    },
    discussions: {
      disc01: {
        id: 'disc01',
        notes: [
          { id: 50, body: 'Please check error handling.', system: false, internal: false, confidential: false },
        ],
      },
      disc_internal: {
        id: 'disc_internal',
        notes: [
          { id: 60, body: 'Internal note', system: false, internal: true, confidential: false },
        ],
      },
    },
    notes: {},
    next_note_id: 200,
    strip_final_lf: false,
    alter_readback: false,
    move_head_after_post: false,
    fail_post_http: null,
    mutate_body_file: null,
    ...initialState,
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
assert host == "${HOST}", f"unexpected host {host}"

state_file = Path(os.environ["FAKE_GL_STATE"])
state = json.loads(state_file.read_text(encoding="utf-8"))
with open(os.environ["FAKE_GL_LOG"], "a", encoding="utf-8") as log:
    log.write(f"{method} {endpoint}\\n")

def save():
    state_file.write_text(json.dumps(state), encoding="utf-8")

if method == "POST":
    assert args[-2:] == ["--input", "-"]
    payload = json.load(sys.stdin)
    assert set(payload.keys()) == {"body"}
    if state.get("fail_post_http"):
        sys.stderr.write(f"secret-token HTTP {state['fail_post_http']}\\n")
        sys.exit(1)
    body = payload["body"]
    if state.get("strip_final_lf") and body.endswith("\\n"):
        body = body[:-1]
    note_id = state["next_note_id"]
    state["next_note_id"] += 1
    note = {
        "id": note_id,
        "body": body,
        "system": False,
        "internal": False,
        "confidential": False,
        "web_url": f"https://${HOST}/group/sub/project/-/merge_requests/7#note_{note_id}",
    }
    if "/discussions/" in endpoint:
        disc_id = endpoint.split("/discussions/")[1].split("/")[0]
        note["type"] = "DiffNote"
        state["discussions"][disc_id]["notes"].append(dict(note))
    else:
        state["notes"][str(note_id)] = dict(note)
    if state.get("move_head_after_post"):
        state["mr"]["diff_refs"]["head_sha"] = "d" * 40
    save()
    print(json.dumps(note))
    sys.exit(0)

if endpoint.endswith("/merge_requests/7"):
    print(json.dumps(state["mr"]))
elif endpoint.endswith("/issues/19"):
    print(json.dumps(state["issue"]))
elif endpoint == "projects/12":
    print(json.dumps(state["project"]))
elif "/discussions/" in endpoint:
    disc_id = endpoint.split("/discussions/")[1]
    if state.get("mutate_body_file"):
        Path(state["mutate_body_file"]).write_text("Tampered during preflight", encoding="utf-8")
        state["mutate_body_file"] = None
        save()
    disc = json.loads(json.dumps(state["discussions"][disc_id]))
    if state.get("alter_readback") and len(disc["notes"]) > 1:
        disc["notes"][-1]["body"] = "unexpected mismatch"
    print(json.dumps(disc))
elif "/notes/" in endpoint:
    note_id = endpoint.split("/notes/")[1]
    note = json.loads(json.dumps(state["notes"][note_id]))
    if state.get("alter_readback"):
        note["body"] = "unexpected mismatch"
    print(json.dumps(note))
else:
    sys.stderr.write(f"HTTP 404 unknown {endpoint}\\n")
    sys.exit(1)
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

  function writeJson(name, value) {
    const file = path.join(root, name);
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  }

  function writeBody(name, text) {
    const file = path.join(root, name);
    fs.writeFileSync(file, text, 'utf8');
    return file;
  }

  function runConfirmed(inputObj) {
    const inputFile = writeJson(`req-${Math.random().toString(36).slice(2)}.json`, inputObj);
    const preview = cli(['run', 'gitlab', 'comment', '--input', inputFile, '--cwd', root, '--dry-run']);
    assert.equal(preview.status, 0, preview.stdout);
    const exec = cli([
      'run', 'gitlab', 'comment', '--input', inputFile, '--cwd', root,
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

  return { root, cli, writeJson, writeBody, runConfirmed, calls, updateState };
}

test('gitlab comment note requires confirmation, delivers once, verifies read-back and blocks duplicates', t => {
  const f = makeFixture(t);
  const bodyFile = f.writeBody('note.md', '已修复空指针分支，详见最新提交。');
  const deliveryDir = path.join(f.root, 'delivery');
  const req = {
    resource: 'note',
    url: MR_URL,
    bodyFile,
    deliveryDir,
    deliveryId: 'mr-7-note-1',
    projectId: 12,
    expectedHeadSha: REFS.head_sha,
    expectedProjectVisibility: 'private',
  };
  const reqFile = f.writeJson('note-req.json', req);
  const preview = f.cli(['run', 'gitlab', 'comment', '--input', reqFile, '--cwd', f.root, '--dry-run']);
  assert.equal(preview.status, 0);
  assert.equal(preview.json.data.effect, 'remote-write');
  assert.equal(preview.json.data.resource, 'note');
  assert.match(preview.json.data.files.bodyFile.sha256, /^[0-9a-f]{64}$/);

  const unconfirmed = f.cli(['run', 'gitlab', 'comment', '--input', reqFile, '--cwd', f.root]);
  assert.equal(unconfirmed.status, 2);
  assert.equal(unconfirmed.json.error.code, 'CONFIRMATION');
  assert.equal(f.calls().length, 0);

  const sent = f.cli([
    'run', 'gitlab', 'comment', '--input', reqFile, '--cwd', f.root,
    '--confirm', preview.json.data.confirmation,
  ]);
  assert.equal(sent.status, 0, sent.stdout);
  assert.equal(sent.json.ok, true);
  assert.equal(sent.json.data.ok, true);
  assert.equal(sent.json.data.data.note_id, 200);
  assert.equal(sent.json.data.data.mode, 'note');
  assert.equal(sent.json.data.data.project_visibility, 'private');

  const logFile = sent.json.data.data.delivery;
  assert.equal(fs.statSync(logFile).mode & 0o777, 0o600);
  const logText = fs.readFileSync(logFile, 'utf8');
  assert(!logText.includes('已修复空指针分支'), 'delivery log must not store body text');
  const events = logText.trim().split('\n').map(line => JSON.parse(line).event);
  assert.deepEqual(events, ['sending', 'response_received', 'created', 'sent']);

  const duplicate = f.cli([
    'run', 'gitlab', 'comment', '--input', reqFile, '--cwd', f.root,
    '--confirm', preview.json.data.confirmation,
  ]);
  assert.equal(duplicate.status, 1);
  assert.equal(duplicate.json.data.error.code, 'delivery_exists');
  assert.equal(f.calls().filter(line => line.startsWith('POST ')).length, 1);
});

test('gitlab comment reply validates discussion, last note ID, internal visibility, trailing LF and read-back', t => {
  const f = makeFixture(t, { strip_final_lf: true });
  const bodyFile = f.writeBody('reply.md', '已在最新提交补齐失败路径校验。\n');
  const deliveryDir = path.join(f.root, 'delivery');

  const wrongLast = f.runConfirmed({
    resource: 'reply',
    url: MR_URL,
    discussionId: 'disc01',
    bodyFile,
    deliveryDir,
    deliveryId: 'reply-stale',
    expectedLastNoteId: 49,
  });
  assert.equal(wrongLast.exec.status, 1);
  assert.equal(wrongLast.exec.json.data.error.code, 'discussion_changed');
  assert.equal(f.calls().filter(line => line.startsWith('POST ')).length, 0);

  const internalBlocked = f.runConfirmed({
    resource: 'reply',
    url: MR_URL,
    discussionId: 'disc_internal',
    bodyFile,
    deliveryDir,
    deliveryId: 'reply-internal',
  });
  assert.equal(internalBlocked.exec.status, 1);
  assert.equal(internalBlocked.exec.json.data.error.code, 'visibility_mismatch');
  assert.equal(f.calls().filter(line => line.startsWith('POST ')).length, 0);

  const okReply = f.runConfirmed({
    resource: 'reply',
    url: MR_URL,
    discussionId: 'disc01',
    bodyFile,
    deliveryDir,
    deliveryId: 'reply-ok',
    expectedHeadSha: REFS.head_sha,
    expectedLastNoteId: 50,
  });
  assert.equal(okReply.exec.status, 0, okReply.exec.stdout);
  assert.equal(okReply.exec.json.data.data.note_id, 200);
  assert.equal(okReply.exec.json.data.data.discussion_id, 'disc01');
  assert.equal(okReply.exec.json.data.data.body_final_lf_removed, true);
  assert.equal(f.calls().filter(line => line.startsWith('POST ')).length, 1);
});

test('gitlab comment supports issue notes and rejects expectedHeadSha on issues, quick actions, and symlinks', t => {
  const f = makeFixture(t);
  const deliveryDir = path.join(f.root, 'delivery');

  const okIssue = f.runConfirmed({
    resource: 'note',
    url: ISSUE_URL,
    bodyFile: f.writeBody('issue-note.md', '确认复现条件，稍后补充修复方案。'),
    deliveryDir,
    deliveryId: 'issue-19-note-1',
  });
  assert.equal(okIssue.exec.status, 0, okIssue.exec.stdout);
  assert.equal(okIssue.exec.json.data.data.resource, 'issues');

  const headOnIssue = f.runConfirmed({
    resource: 'note',
    url: ISSUE_URL,
    bodyFile: f.writeBody('issue-note-2.md', '有效正文'),
    deliveryDir,
    deliveryId: 'issue-19-note-2',
    expectedHeadSha: REFS.head_sha,
  });
  assert.equal(headOnIssue.exec.status, 1);
  assert.equal(headOnIssue.exec.json.data.error.code, 'invalid_input');

  for (const [label, text] of [
    ['quick-action', '说明\n  /close\n'],
    ['emoji-only', ':thumbsup: 👍'],
    ['blank', '   \n\t '],
  ]) {
    const res = f.runConfirmed({
      resource: 'note',
      url: MR_URL,
      bodyFile: f.writeBody(`bad-${label}.md`, text),
      deliveryDir,
      deliveryId: `bad-${label}`,
    });
    assert.equal(res.exec.status, 1, label);
    assert.equal(res.exec.json.data.error.code, 'invalid_input', label);
  }

  const realDir = path.join(f.root, 'real');
  fs.mkdirSync(realDir);
  const linkDir = path.join(f.root, 'link');
  fs.symlinkSync(realDir, linkDir);
  const symRes = f.runConfirmed({
    resource: 'note',
    url: MR_URL,
    bodyFile: f.writeBody('sym.md', '正常评论'),
    deliveryDir: path.join(linkDir, 'sub'),
    deliveryId: 'sym-1',
  });
  assert.equal(symRes.exec.status, 1);
  assert.equal(symRes.exec.json.data.error.code, 'invalid_input');
});

test('gitlab comment stops on preflight tamper and reports delivery_uncertain on post failure or drift', t => {
  const f = makeFixture(t);
  const deliveryDir = path.join(f.root, 'delivery');

  const tamperedBody = f.writeBody('tamper.md', '原始已批准正文');
  f.updateState({ mutate_body_file: tamperedBody });
  const tamperRes = f.runConfirmed({
    resource: 'reply',
    url: MR_URL,
    discussionId: 'disc01',
    bodyFile: tamperedBody,
    deliveryDir,
    deliveryId: 'reply-tamper',
  });
  assert.equal(tamperRes.exec.status, 1);
  assert.equal(tamperRes.exec.json.data.error.code, 'invalid_input');
  assert.equal(f.calls().filter(line => line.startsWith('POST ')).length, 0);

  f.updateState({ fail_post_http: 502 });
  const failedPost = f.runConfirmed({
    resource: 'note',
    url: MR_URL,
    bodyFile: f.writeBody('fail.md', '尝试发送但服务端报错'),
    deliveryDir,
    deliveryId: 'note-fail-502',
  });
  assert.equal(failedPost.exec.status, 1);
  assert.equal(failedPost.exec.json.data.error.code, 'delivery_uncertain');
  assert.equal(failedPost.exec.json.data.error.cause, 'glab_failed');
  assert(!JSON.stringify(failedPost.exec.json).includes('secret-token'));
  const failLog = fs.readFileSync(failedPost.exec.json.data.error.delivery, 'utf8');
  assert(failLog.includes('"event": "needs_confirmation"'));

  const retryBlocked = f.runConfirmed({
    resource: 'note',
    url: MR_URL,
    bodyFile: f.writeBody('fail-retry.md', '尝试发送但服务端报错'),
    deliveryDir,
    deliveryId: 'note-fail-502',
  });
  assert.equal(retryBlocked.exec.status, 1);
  assert.equal(retryBlocked.exec.json.data.error.code, 'delivery_exists');

  f.updateState({ fail_post_http: null, move_head_after_post: true });
  const movedHead = f.runConfirmed({
    resource: 'note',
    url: MR_URL,
    bodyFile: f.writeBody('moved.md', '发送后 MR head 移动'),
    deliveryDir,
    deliveryId: 'note-moved',
    expectedHeadSha: REFS.head_sha,
  });
  assert.equal(movedHead.exec.status, 1);
  assert.equal(movedHead.exec.json.data.error.code, 'delivery_uncertain');
  assert.equal(movedHead.exec.json.data.error.cause, 'snapshot_changed');
  assert(fs.readFileSync(movedHead.exec.json.data.error.delivery, 'utf8').includes('"note_id": 200'));
});
