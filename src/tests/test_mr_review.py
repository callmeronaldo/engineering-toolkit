import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "mr" / "scripts" / "publish.py"
spec = importlib.util.spec_from_file_location("mr_review", SCRIPT)
mr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mr)
read = sys.modules["mr"]
READ_SCRIPT = Path(read.__file__)

HOST = "gitlab.example.test"
URL = f"https://{HOST}/group/sub/project/-/merge_requests/7"
REFS = {"base_sha": "a" * 40, "start_sha": "b" * 40, "head_sha": "c" * 40}
SNAPSHOT = {"host": HOST, "project_id": "12", "iid": "7", **REFS}
MR = {"id": 42, "project_id": 12, "iid": 7, "web_url": URL, "title": "Review",
      "description": "Requirement", "state": "opened", "diff_refs": REFS,
      "private_unused_field": "must not be returned"}
VERSION = {"id": 9, **{key.replace("_sha", "_commit_sha"): value for key, value in REFS.items()}}
DIFF = "@@ -10,2 +10,2 @@\n same\n-old\n+new\n"


def comment(inline=False):
    return {**SNAPSHOT, "id": "run_C001", "type": "行内" if inline else "普通",
            "old_path": "before.py" if inline else None,
            "new_path": "after.py" if inline else None,
            "old_line": None, "new_line": 11 if inline else None,
            "body": "数据校验缺失。\nPlease verify the restored data.\n"}


class FakeGitLab:
    def __init__(self):
        self.host = HOST
        self.calls = []
        self.mr = copy.deepcopy(MR)
        self.versions = [copy.deepcopy(VERSION)]
        self.diffs = [{"old_path": "before.py", "new_path": "after.py", "diff": DIFF}]
        self.fail_notes = False
        self.timeout_post = False
        self.alter_response = False
        self.response_body = None
        self.change_after_post = False
        self.after_versions = None
        self.suggestions = []

    def api(self, endpoint, *, body=None, paginate=False):
        self.calls.append((endpoint, copy.deepcopy(body), paginate))
        if body is not None:
            if self.timeout_post:
                raise mr.ReviewError("glab_timeout", "timeout")
            if self.change_after_post:
                self.mr["diff_refs"]["head_sha"] = "d" * 40
            note = {"id": 101, "body": "wrong" if self.alter_response else body["body"], "system": False}
            if self.response_body is not None:
                note["body"] = self.response_body
            if endpoint.endswith("/discussions"):
                note.update(type="DiffNote", position=body["position"], suggestions=copy.deepcopy(self.suggestions))
                return {"id": "discussion-1", "notes": [note]}
            return note
        if endpoint.endswith("/versions/9"):
            return {**VERSION, "diffs": self.diffs}
        if "/versions?" in endpoint:
            if self.after_versions:
                self.after_versions()
            return self.versions
        if "/commits?" in endpoint:
            return [{"id": "e" * 40, "title": "Change", "message": "Requirement", "secret_field": "omit"}]
        if "/discussions?" in endpoint:
            return [{"id": "discussion-old", "individual_note": False,
                     "notes": [{"id": 5, "body": "old", "resolved": True, "position": {"head_sha": "old"},
                                "suggestions": copy.deepcopy(self.suggestions)}]}]
        if "/notes?" in endpoint:
            if self.fail_notes:
                raise mr.ReviewError("glab_failed", "second page failed")
            return [{"id": 5, "body": "updated", "resolved": True, "author": {"id": 17, "username": "reviewer"}},
                    {"id": 6, "body": "event", "system": True}]
        return copy.deepcopy(self.mr)

    def listing(self, endpoint):
        return self.api(endpoint + "?per_page=100", paginate=True)

    @property
    def posts(self):
        return [call for call in self.calls if call[1] is not None]


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.request = self.root / "request.json"
        self.fake = FakeGitLab()
        for module in (mr, read):
            active = patch.object(module, "GitLab", return_value=self.fake)
            active.start()
            self.addCleanup(active.stop)

    def prepare(self, inline=False, body=None):
        self.value = comment(inline)
        if body is not None:
            self.value["body"] = body
        self.request.write_text(json.dumps(self.value, ensure_ascii=False), encoding="utf-8")
        self.digest = mr.preview(self.value)["digest"]
        result = mr.record_approval(self.request, self.root / "approvals", self.digest, "conversation: approved C001")
        self.approval = Path(result["approval"])
        return result

    def publish(self):
        return mr.publish(self.request, self.approval, self.root / "delivery", self.digest)

    def test_collect_all_sources_deduplicates_and_whitelists(self):
        result = read.collect(URL)
        self.assertTrue(result["complete"])
        self.assertEqual(result["snapshot"], SNAPSHOT)
        self.assertEqual(len(result["comments"]), 2)
        self.assertEqual(result["comments"][0]["discussion_id"], "discussion-old")
        self.assertEqual(result["comments"][0]["body"], "updated")
        self.assertEqual(result["comments"][0]["author"], {"id": 17, "username": "reviewer"})
        self.assertEqual(result["comments"][0]["position"]["head_sha"], "old")
        self.assertNotIn("private_unused_field", result["mr"])
        self.assertNotIn("secret_field", result["commits"][0])
        evidence = read.comment_evidence(result)
        self.assertEqual(evidence["identity"], SNAPSHOT)
        self.assertIsNone(evidence["period"])
        self.assertTrue(evidence["coverage"]["complete"])
        self.assertEqual(len(evidence["records"]), 2)
        self.assertEqual(evidence["records"][0]["authorId"], 17)
        self.assertNotIn("body", evidence["records"][0])
        self.assertNotIn("reviewer", json.dumps(evidence))
        self.assertEqual(sum(call[2] for call in self.fake.calls), 3)
        self.assertIn("group%2Fsub%2Fproject", self.fake.calls[0][0])
        self.assertFalse(self.fake.posts)

    def test_collect_failure_retains_partial_and_is_not_complete(self):
        self.fake.fail_notes = True
        with self.assertRaises(mr.ReviewError) as caught:
            read.collect(URL)
        partial = caught.exception.details["partial"]
        self.assertFalse(partial["complete"])
        self.assertEqual(len(partial["comments"]), 1)
        self.assertTrue(partial["sources"]["discussions"]["complete"])
        self.assertNotIn("notes", partial["sources"])
        evidence = read.comment_evidence(partial, caught.exception.code)
        self.assertFalse(evidence["coverage"]["complete"])
        self.assertEqual(evidence["errors"], [caught.exception.code])
        self.assertEqual(len(evidence["records"]), 1)
        self.assertNotIn("body", evidence["records"][0])

    def test_collect_detects_moved_head(self):
        original = self.fake.api
        def changing(endpoint, **kwargs):
            result = original(endpoint, **kwargs)
            if endpoint == mr.mr_endpoint(SNAPSHOT):
                result["diff_refs"]["head_sha"] = "d" * 40
            return result
        self.fake.api = changing
        with self.assertRaises(mr.ReviewError) as caught:
            read.collect(URL)
        self.assertEqual(caught.exception.code, "snapshot_changed")
        self.assertFalse(caught.exception.details["partial"]["complete"])

    def test_snapshot_checks_returned_identity(self):
        self.fake.mr["web_url"] = URL.replace("/7", "/8")
        with self.assertRaises(mr.ReviewError):
            read.fetch_snapshot(URL)

    def test_preview_has_no_remote_calls_and_preserves_body(self):
        value = comment(True)
        result = mr.preview(value)
        self.assertEqual(result["payload"]["body"], value["body"])
        self.assertNotIn("old_line", result["payload"]["position"])
        self.assertEqual(result["payload"]["position"]["new_line"], 11)
        self.assertFalse(self.fake.calls)

    def test_approval_is_local_and_does_not_overwrite(self):
        self.prepare()
        first = self.approval.read_bytes()
        result = mr.record_approval(self.request, self.root / "approvals", self.digest, "conversation: approved again")
        self.assertNotEqual(result["approval"], str(self.approval))
        self.assertEqual(self.approval.read_bytes(), first)
        self.assertFalse(self.fake.calls)

    def test_approval_requires_the_confirmed_digest(self):
        self.prepare()
        with self.assertRaises(mr.ReviewError):
            mr.record_approval(self.request, self.root / "approvals", "wrong", "conversation")

    def test_publish_ordinary_records_success_and_refuses_repeat(self):
        self.prepare()
        result = self.publish()
        self.assertEqual(result["note_id"], 101)
        self.assertNotIn("body_final_lf_removed", result)
        events = [json.loads(line)["event"] for line in Path(result["delivery"]).read_text().splitlines()]
        self.assertEqual(events, ["sending", "response_received", "created", "sent"])
        with self.assertRaises(mr.ReviewError) as caught:
            self.publish()
        self.assertEqual(caught.exception.code, "delivery_exists")
        self.assertEqual(len(self.fake.posts), 1)

    def test_publish_inline_matches_version_paths_and_lines(self):
        self.prepare(True)
        self.assertEqual(self.publish()["discussion_id"], "discussion-1")
        self.assertEqual(self.fake.posts[0][1]["position"]["old_path"], "before.py")

    def test_publish_accepts_one_final_lf_removed_from_response(self):
        for inline in (False, True):
            with self.subTest(inline=inline), tempfile.TemporaryDirectory() as directory:
                self.root = Path(directory)
                self.request = self.root / "request.json"
                self.fake.calls.clear()
                self.prepare(inline)
                self.fake.response_body = self.value["body"][:-1]
                result = self.publish()
                self.assertTrue(result["body_final_lf_removed"])
                self.assertEqual(self.fake.posts[0][1]["body"], self.value["body"])
                events = [json.loads(line) for line in Path(result["delivery"]).read_text().splitlines()]
                self.assertEqual([event["event"] for event in events],
                                 ["sending", "response_received", "created", "sent"])
                self.assertTrue(events[-1]["body_final_lf_removed"])

    def test_publish_rejects_other_body_differences(self):
        for body, response in (("text\n\n", "text"), ("text\n", "text \n"),
                               ("text", "text\n"), ("text\n", "text\r\n")):
            with self.subTest(body=body, response=response), tempfile.TemporaryDirectory() as directory:
                self.root = Path(directory)
                self.request = self.root / "request.json"
                self.fake.calls.clear()
                self.prepare(True, body=body)
                self.fake.response_body = response
                with self.assertRaises(mr.ReviewError) as caught:
                    self.publish()
                self.assertEqual(caught.exception.code, "delivery_uncertain")
                record = Path(caught.exception.details["delivery"]).read_text()
                self.assertIn('"event": "needs_confirmation"', record)
                self.assertNotIn('"event": "sent"', record)
                with self.assertRaises(mr.ReviewError) as repeated:
                    self.publish()
                self.assertEqual(repeated.exception.code, "delivery_exists")
                self.assertEqual(len(self.fake.posts), 1)

    def test_publish_suggestion_returns_gitlab_metadata_without_applying(self):
        body = "建议核对恢复数据：\n```suggestion:-0+0\nassert restored == source\n```\n"
        self.prepare(True, body=body)
        self.fake.suggestions = [{"id": 23, "from_line": 11, "to_line": 11,
                                  "appliable": True, "applied": False,
                                  "from_content": "new", "to_content": "assert restored == source"}]
        result = self.publish()
        self.assertEqual(result["suggestions"], self.fake.suggestions)
        self.assertEqual(len(self.fake.posts), 1)
        endpoint, payload, _ = self.fake.posts[0]
        self.assertTrue(endpoint.endswith("/discussions"))
        self.assertEqual(payload["body"], body)
        self.assertEqual(payload["position"]["new_line"], 11)
        self.assertNotIn("old_line", payload["position"])
        self.assertNotIn("from_content", Path(result["delivery"]).read_text())
        self.assertNotIn("to_content", Path(result["delivery"]).read_text())

    def test_suggestion_not_recognized_is_visible_without_automatic_retry(self):
        self.prepare(True, body="建议替换：\n```suggestion:-0+0\nnew text\n```\n")
        result = self.publish()
        self.assertEqual(result["suggestions"], [])
        self.assertEqual(len(self.fake.posts), 1)
        with self.assertRaises(mr.ReviewError):
            self.publish()

    def test_collect_preserves_suggestion_state_when_merging_notes(self):
        self.fake.suggestions = [{"id": 23, "from_line": 11, "to_line": 11,
                                  "appliable": False, "applied": True,
                                  "from_content": "before", "to_content": "after"}]
        result = read.collect(URL)
        self.assertEqual(result["comments"][0]["suggestions"], self.fake.suggestions)
        self.assertEqual(result["comments"][0]["body"], "updated")

    def test_invalid_or_hidden_inline_location_stops_without_post(self):
        for invalid in ({"diff": ""}, {"diff": None}, {"too_large": True}, {"new_path": "wrong.py"},
                        {"diff": "@@ -1 +1 @@\n-old\n+new\n"}):
            with self.subTest(invalid=invalid):
                self.prepare(True)
                self.fake.diffs = [{"old_path": "before.py", "new_path": "after.py", "diff": DIFF, **invalid}]
                with self.assertRaises(mr.ReviewError):
                    self.publish()
                self.assertFalse(self.fake.posts)

    def test_changed_snapshot_or_version_stops_without_post(self):
        self.prepare()
        self.fake.mr["diff_refs"]["base_sha"] = "d" * 40
        with self.assertRaises(mr.ReviewError):
            self.publish()
        self.fake.mr = copy.deepcopy(MR)
        self.fake.versions[0]["start_commit_sha"] = "d" * 40
        with self.assertRaises(mr.ReviewError):
            self.publish()
        self.assertFalse(self.fake.posts)

    def test_changed_request_or_approval_stops_without_post(self):
        self.prepare()
        changed = {**self.value, "body": "Changed"}
        self.request.write_text(json.dumps(changed), encoding="utf-8")
        with self.assertRaises(mr.ReviewError):
            self.publish()
        self.request.write_text(json.dumps(self.value), encoding="utf-8")
        receipt = mr.load_json(self.approval)
        receipt["digest"] = "wrong"
        self.approval.write_text(json.dumps(receipt), encoding="utf-8")
        with self.assertRaises(mr.ReviewError):
            self.publish()
        self.assertFalse(self.fake.posts)

    def test_reloads_request_after_preflight(self):
        self.prepare()
        self.fake.after_versions = lambda: self.request.write_text(
            json.dumps({**self.value, "body": "Changed while querying"}), encoding="utf-8")
        with self.assertRaises(mr.ReviewError):
            self.publish()
        self.assertFalse(self.fake.posts)

    def test_timeout_blocks_restart_and_preserves_sending_record(self):
        self.prepare()
        self.fake.timeout_post = True
        with self.assertRaises(mr.ReviewError) as caught:
            self.publish()
        self.assertEqual(caught.exception.code, "delivery_uncertain")
        self.assertIn('"event": "sending"', Path(caught.exception.details["delivery"]).read_text())
        with self.assertRaises(mr.ReviewError):
            self.publish()
        self.assertEqual(len(self.fake.posts), 1)

    def test_response_mismatch_keeps_created_id_and_does_not_retry(self):
        self.prepare()
        self.fake.alter_response = True
        with self.assertRaises(mr.ReviewError) as caught:
            self.publish()
        record = Path(caught.exception.details["delivery"]).read_text()
        self.assertIn('"note_id": 101', record)
        self.assertIn('"event": "needs_confirmation"', record)
        self.assertEqual(len(self.fake.posts), 1)

    def test_head_moves_after_post_reports_uncertain_and_keeps_id(self):
        self.prepare()
        self.fake.change_after_post = True
        with self.assertRaises(mr.ReviewError) as caught:
            self.publish()
        self.assertEqual(caught.exception.details["cause"], "snapshot_changed")
        self.assertIn('"note_id": 101', Path(caught.exception.details["delivery"]).read_text())

    def test_existing_legacy_or_incomplete_delivery_blocks_post(self):
        self.prepare()
        directory = self.root / "delivery"
        directory.mkdir()
        (directory / "run_C001.md").write_text("发送中", encoding="utf-8")
        with self.assertRaises(mr.ReviewError):
            self.publish()
        self.assertFalse(self.fake.posts)

    def test_concurrent_delivery_reservation_blocks_post(self):
        self.prepare()
        directory = self.root / "delivery"
        def reserve():
            (directory / "run_C001.md").write_text("sending", encoding="utf-8")
        self.fake.after_versions = reserve
        with self.assertRaises(mr.ReviewError) as caught:
            self.publish()
        self.assertEqual(caught.exception.code, "delivery_exists")
        self.assertFalse(self.fake.posts)

    def test_symlink_output_directory_rejected(self):
        target = self.root / "real"
        target.mkdir()
        link = self.root / "link"
        link.symlink_to(target, target_is_directory=True)
        with self.assertRaises(mr.ReviewError):
            mr.safe_output_directory(link / "child")
        self.assertFalse((target / "child").exists())

    def test_post_never_happens_if_record_cannot_be_persisted(self):
        self.prepare()
        with patch.object(mr.os, "fsync", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.publish()
        self.assertFalse(self.fake.posts)


class ValidationTests(unittest.TestCase):
    def test_rejects_unsafe_urls(self):
        for url in ("http://gitlab.example.test/g/p/-/merge_requests/1",
                    "https://token@gitlab.example.test/g/p/-/merge_requests/1",
                    "https://gitlab.example.test/g/../p/-/merge_requests/1",
                    "https://gitlab.example.test/g/p/-/merge_requests/0"):
            with self.subTest(url=url), self.assertRaises(mr.ReviewError):
                read.parse_mr_url(url)

    def test_rejects_quick_actions_emoji_and_unknown_fields(self):
        for body in ("/merge", "Text\n  /close", "Text\r/close", ":thumbsup:", "👍", "1️⃣", "   "):
            with self.subTest(body=body), self.assertRaises(mr.ReviewError):
                mr.preview({**comment(), "body": body})
        with self.assertRaises(mr.ReviewError):
            mr.preview({**comment(), "extra_endpoint": "merge"})
        with self.assertRaises(mr.ReviewError):
            mr.preview({**comment(), "id": "../outside"})
        with self.assertRaises(mr.ReviewError):
            mr.preview({**comment(True), "new_line": True})

    def test_suggestion_payload_and_digest_cover_code_and_text_replacements(self):
        for path, replacement in (("worker.cpp", "return result;"),
                                  ("test_restore.py", "assert restored == source\nassert count == expected"),
                                  ("guide.md", "升级前请备份配置文件。")):
            with self.subTest(path=path):
                value = {**comment(True), "old_path": path, "new_path": path,
                         "body": "建议修改：\n```suggestion:-0+0\n" + replacement + "\n```\n"}
                result = mr.preview(value)
                self.assertEqual(result["payload"]["body"], value["body"])
                self.assertEqual(result["payload"]["position"]["new_path"], path)
                self.assertNotEqual(result["digest"], mr.preview({**value, "body": value["body"] + "补充说明"})["digest"])
                changed = {**value, "body": value["body"].replace(replacement, "different replacement")}
                self.assertNotEqual(result["digest"], mr.preview(changed)["digest"])

    def test_diff_positions_include_context_deletions_and_additions(self):
        self.assertTrue(mr.diff_has_position(DIFF, 10, 10))
        self.assertTrue(mr.diff_has_position(DIFF, 11, None))
        self.assertTrue(mr.diff_has_position(DIFF, None, 11))
        self.assertFalse(mr.diff_has_position(DIFF, 11, 11))
        self.assertFalse(mr.diff_has_position(DIFF, None, 99))
        self.assertTrue(mr.diff_has_position("@@ -0,0 +1 @@\n+new\n", None, 1))
        self.assertTrue(mr.diff_has_position("@@ -1 +0,0 @@\n-old\n", 1, None))
        self.assertFalse(mr.diff_has_position("@@ -0,0 +1 @@\n+new\n+extra\n", None, 2))

    @unittest.skipUnless(shutil.which("node"), "Node only needed for legacy digest compatibility test")
    def test_digest_matches_existing_node_contract(self):
        value = {**comment(True), "body": '中文 "quoted"\\path\n\t\u2028\u2029😀'}
        result = subprocess.run(["node", "-e", "const fs=require('fs'),c=require('crypto');"
                                 "const a=JSON.parse(fs.readFileSync(0,'utf8'));"
                                 "process.stdout.write(c.createHash('sha256').update(JSON.stringify(a)).digest('hex'));"],
                                input=json.dumps([value[key] for key in mr.COMMENT_FIELDS]),
                                text=True, capture_output=True, check=True)
        self.assertEqual(mr.preview(value)["digest"], result.stdout)

    def test_glab_transport_uses_explicit_get_host_and_pagination(self):
        with patch.object(mr.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, '[{"id":1},{"id":2}]', '')) as run:
            result = mr.GitLab(HOST).listing("projects/12/merge_requests/7/notes")
        args = run.call_args.args[0]
        self.assertEqual(result, [{"id": 1}, {"id": 2}])
        self.assertIn("--paginate", args)
        self.assertEqual(args[args.index("--method") + 1], "GET")
        self.assertEqual(args[args.index("--hostname") + 1], HOST)
        self.assertIn("?per_page=100", args[-2])

    def test_read_only_transport_rejects_a_write_body(self):
        with patch.object(read.subprocess, "run") as run:
            with self.assertRaises(TypeError):
                read.GitLab(HOST).api("projects/12/merge_requests/7/notes", body={"body": "fixture"})
            run.assert_not_called()

    def test_glab_post_uses_literal_json_stdin(self):
        payload = {"body": "literal :branch @filename $TOKEN"}
        with patch.object(mr.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, '{"id":1}', '')) as run:
            mr.GitLab(HOST).api("projects/12/merge_requests/7/notes", body=payload)
        args = run.call_args.args[0]
        self.assertEqual(args[args.index("--method") + 1], "POST")
        self.assertEqual(args[-2:], ["--input", "-"])
        self.assertEqual(json.loads(run.call_args.kwargs["input"]), payload)
        self.assertNotIn("--field", args)

    def test_glab_failure_does_not_accept_partial_output_or_leak_stderr(self):
        result = subprocess.CompletedProcess([], 1, '[{"id":1}]', 'secret-token HTTP 403')
        with patch.object(mr.subprocess, "run", return_value=result), self.assertRaises(mr.ReviewError) as caught:
            mr.GitLab(HOST).listing("projects/12/merge_requests/7/notes")
        self.assertEqual(caught.exception.details["http_status"], 403)
        self.assertNotIn("secret-token", str(caught.exception.details))

    def test_glab_invalid_json_and_timeout_are_structured(self):
        with patch.object(mr.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, 'not json', '')):
            with self.assertRaises(mr.ReviewError) as caught:
                mr.GitLab(HOST).api("projects/12")
            self.assertEqual(caught.exception.code, "invalid_response")
        with patch.object(mr.subprocess, "run", side_effect=subprocess.TimeoutExpired("glab", 120)):
            with self.assertRaises(mr.ReviewError) as caught:
                mr.GitLab(HOST).api("projects/12")
            self.assertEqual(caught.exception.code, "glab_timeout")

    def test_cli_workflow_with_fake_glab_executable(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            executable = root / "glab"
            executable.write_text(f"#!{sys.executable}\n" + '''import json, os, sys
from pathlib import Path
args = sys.argv[1:]
method = args[args.index("--method") + 1]
endpoint = args[args.index("--output") + 2]
assert args[args.index("--hostname") + 1] == "gitlab.example.test"
fixture = json.loads(Path(os.environ["FAKE_GL_MR"]).read_text())
with open(os.environ["FAKE_GL_LOG"], "a") as log:
    log.write(method + " " + endpoint + "\\n")
if method == "POST":
    assert args[-2:] == ["--input", "-"]
    body = json.load(sys.stdin)
    result = {"id": 101, "body": body["body"], "system": False}
elif "?per_page=100" in endpoint:
    assert "--paginate" in args
    if "/versions?" in endpoint:
        result = [{"id": 9, **{k.replace("_sha", "_commit_sha"): v for k, v in fixture["diff_refs"].items()}}]
    else:
        result = []
else:
    result = fixture
print(json.dumps(result))
''', encoding="utf-8")
            executable.chmod(0o700)
            fixture = root / "mr.json"
            fixture.write_text(json.dumps(MR), encoding="utf-8")
            log = root / "calls.log"
            env = {**os.environ, "PATH": str(root) + os.pathsep + os.environ["PATH"],
                   "FAKE_GL_MR": str(fixture), "FAKE_GL_LOG": str(log)}
            def invoke(*args, status=0):
                script = READ_SCRIPT if args[0] in ("snapshot", "collect") else SCRIPT
                result = subprocess.run([sys.executable, str(script), *args], env=env,
                                        text=True, capture_output=True, check=False)
                self.assertEqual(result.returncode, status, result.stdout + result.stderr)
                return json.loads(result.stdout)
            self.assertTrue(invoke("collect", URL)["data"]["complete"])
            request = root / "request.json"
            request.write_text(json.dumps(comment()), encoding="utf-8")
            digest = invoke("preview", "--request", str(request))["data"]["digest"]
            approval = invoke("record-approval", "--request", str(request),
                              "--approval-dir", str(root / "approvals"), "--confirmed-digest", digest,
                              "--source", "conversation: explicit approval")["data"]["approval"]
            args = ("publish", "--request", str(request), "--approval", approval,
                    "--confirmed-digest", digest, "--delivery-dir", str(root / "delivery"))
            self.assertEqual(invoke(*args)["data"]["note_id"], 101)
            self.assertEqual(invoke(*args, status=1)["error"]["code"], "delivery_exists")
            self.assertEqual(sum(line.startswith("POST ") for line in log.read_text().splitlines()), 1)

            toolkit = Path(__file__).resolve().parents[2] / "toolkit"
            env["TOOLKIT_STATE"] = str(root / "toolkit-state.json")
            def run_toolkit(*args, status=0):
                result = subprocess.run(["node", str(toolkit), *args], cwd=root, env=env,
                                        text=True, capture_output=True, check=False)
                self.assertEqual(result.returncode, status, result.stdout + result.stderr)
                return json.loads(result.stdout)
            def input_file(name, value):
                path = root / name
                path.write_text(json.dumps(value), encoding="utf-8")
                return str(path)

            run_toolkit("init", "--yes")
            mr_input = input_file("mr-input.json", {"url": URL})
            collected = run_toolkit("run", "gitlab", "mr-collect", "--input", mr_input)
            self.assertTrue(collected["ok"] and collected["data"]["ok"])
            self.assertTrue(collected["data"]["data"]["complete"])
            evidence_input = input_file("evidence.json", {"url": URL, "evidence": True})
            evidence = run_toolkit("run", "gitlab", "mr-collect", "--input", evidence_input)["data"]
            self.assertEqual(evidence["source"], "gitlab.mr-comments")
            self.assertTrue(evidence["coverage"]["complete"])
            self.assertEqual(evidence["records"], [])
            self.assertIn("single-mr-only", evidence["limitations"])
            preview_input = input_file("preview-input.json", {"request": str(request)})
            preview = run_toolkit("run", "mr", "preview", "--input", preview_input)
            comment_digest = preview["data"]["data"]["digest"]
            approval_input = input_file("approval-input.json", {
                "request": str(request), "confirmedDigest": comment_digest,
                "source": "fixture: explicit approval", "approvalDir": str(root / "cli-approvals"),
            })
            approval_args = ("run", "mr", "record-approval", "--input", approval_input)
            approval_plan = run_toolkit(*approval_args, "--dry-run")["data"]
            rejected = run_toolkit(*approval_args, "--confirm", comment_digest, status=2)
            self.assertEqual(rejected["error"]["code"], "CONFIRMATION")
            approval = run_toolkit(*approval_args, "--confirm", approval_plan["confirmation"])
            approval_path = approval["data"]["data"]["approval"]
            publish_input = input_file("publish-input.json", {
                "request": str(request), "approval": approval_path, "confirmedDigest": comment_digest,
                "deliveryDir": str(root / "cli-delivery"),
            })
            publish_args = ("run", "mr", "publish", "--input", publish_input)
            publish_plan = run_toolkit(*publish_args, "--dry-run")["data"]
            denied = run_toolkit(*publish_args, status=2)
            self.assertEqual(denied["error"]["code"], "CONFIRMATION")
            published = run_toolkit(*publish_args, "--confirm", publish_plan["confirmation"])
            self.assertEqual(published["data"]["data"]["note_id"], 101)
            repeated = run_toolkit(*publish_args, "--confirm", publish_plan["confirmation"], status=1)
            self.assertEqual(repeated["data"]["error"]["code"], "delivery_exists")
            self.assertEqual(sum(line.startswith("POST ") for line in log.read_text().splitlines()), 2)

    def test_cli_preview_and_invalid_input_return_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "comment.json"
            path.write_text(json.dumps(comment()), encoding="utf-8")
            result = subprocess.run([sys.executable, str(SCRIPT), "preview", "--request", str(path)],
                                    text=True, capture_output=True, check=False)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(json.loads(result.stdout)["ok"])
            path.write_text('{"bad": true}', encoding="utf-8")
            result = subprocess.run([sys.executable, str(SCRIPT), "preview", "--request", str(path)],
                                    text=True, capture_output=True, check=False)
            self.assertEqual(result.returncode, 1)
            self.assertFalse(json.loads(result.stdout)["ok"])


if __name__ == "__main__":
    unittest.main()
