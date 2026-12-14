#!/usr/bin/env python3
"""Explicitly approved MR comment delivery through glab."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from datetime import datetime, timezone

# The CLI checks and binds gitlab as a required source before running this script.
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "gitlab" / "scripts"))
from mr import REFS, GitLab as ReadGitLab, ReviewError, require, now, select, validate_host, mr_snapshot, mr_endpoint


COMMENT_FIELDS = (
    "host", "project_id", "iid", *REFS, "id", "type",
    "old_path", "new_path", "old_line", "new_line", "body",
)


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


class GitLab(ReadGitLab):
    def api(self, endpoint, *, body=None, paginate=False):
        if body is None:
            return super().api(endpoint, paginate=paginate)
        command = ["glab", "api", "--hostname", self.host, "--method", "POST",
                   "--output", "json", endpoint]
        if paginate:
            command.append("--paginate")
        command.extend(["--input", "-"])
        env = os.environ.copy()
        env.pop("GLAB_DEBUG_HTTP", None)
        env.pop("DEBUG", None)
        try:
            result = subprocess.run(
                command, input=json.dumps(body, ensure_ascii=False),
                capture_output=True, text=True, encoding="utf-8", timeout=120, env=env,
                check=False,
            )
        except subprocess.TimeoutExpired:
            raise ReviewError("glab_timeout", "glab request timed out; no retry performed",
                              method="POST", endpoint=endpoint) from None
        except OSError:
            raise ReviewError("glab_unavailable", "Could not execute glab") from None
        if result.returncode:
            status = re.search(r"HTTP[ /]+([45][0-9]{2})", result.stderr)
            raise ReviewError("glab_failed", "glab failed; verify host, access and connectivity",
                              method="POST", endpoint=endpoint, exit_code=result.returncode,
                              http_status=int(status[1]) if status else None)
        try:
            value = json.loads(result.stdout)
        except json.JSONDecodeError:
            raise ReviewError("invalid_response", "glab did not return one JSON value",
                              method="POST", endpoint=endpoint) from None
        if paginate and not isinstance(value, list):
            raise ReviewError("invalid_response", "Expected a paginated JSON array", endpoint=endpoint)
        return value


def validate_comment(comment):
    require(isinstance(comment, dict) and set(comment) == set(COMMENT_FIELDS),
            "Comment must contain exactly the documented fields")
    validate_host(comment["host"])
    for key in ("project_id", "iid"):
        require(isinstance(comment[key], str) and re.fullmatch(r"[1-9][0-9]*", comment[key]),
                key + " must be a positive decimal string")
    for key in REFS:
        require(isinstance(comment[key], str) and
                re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", comment[key]), "Invalid " + key)
    require(isinstance(comment["id"], str) and re.fullmatch(r"[A-Za-z0-9_-]+", comment["id"]),
            "Invalid comment ID")
    require(comment["type"] in ("普通", "行内"), "type must be 普通 or 行内")
    body = comment["body"]
    require(isinstance(body, str) and body.strip(), "Comment body must not be empty")
    require(not any(line.lstrip().startswith("/") for line in body.splitlines()),
            "Slash-leading lines may invoke GitLab quick actions")
    without_emoji = re.sub(r":[A-Za-z0-9_+-]+:|[#*0-9]\ufe0f?\u20e3", "", body)
    require(any(char.isalnum() for char in without_emoji), "Emoji/symbol-only comments are not supported")
    require(not any(0xD800 <= ord(char) <= 0xDFFF for char in body), "Body contains unpaired surrogates")
    if comment["type"] == "普通":
        require(all(comment[key] is None for key in ("old_path", "new_path", "old_line", "new_line")),
                "Ordinary comments must have null position fields")
    else:
        for key in ("old_path", "new_path"):
            require(isinstance(comment[key], str) and comment[key] and "\x00" not in comment[key],
                    "Inline comments require both paths")
        for key in ("old_line", "new_line"):
            require(comment[key] is None or type(comment[key]) is int and 0 < comment[key] <= 2**53 - 1,
                    "Lines must be null or positive safe integers")
        require(comment["old_line"] is not None or comment["new_line"] is not None,
                "Inline comments require a line")
    return comment


def preview(comment):
    validate_comment(comment)
    values = [comment[key] for key in COMMENT_FIELDS]
    canonical = json.dumps(values, ensure_ascii=False, separators=(",", ":"))
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    payload = {"body": comment["body"]}
    suffix = "/notes"
    if comment["type"] == "行内":
        suffix = "/discussions"
        payload["position"] = {
            "position_type": "text", **select(comment, (*REFS, "old_path", "new_path")),
            **{key: comment[key] for key in ("old_line", "new_line") if comment[key] is not None},
        }
    return {"comment": comment, "digest": digest, "method": "POST",
            "endpoint": mr_endpoint(comment) + suffix, "payload": payload}


def diff_has_position(diff, old_line, new_line):
    old = new = None
    old_remaining = new_remaining = 0
    for line in diff.splitlines():
        hunk = re.match(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", line)
        if hunk:
            old, new = int(hunk[1]), int(hunk[3])
            old_remaining = int(hunk[2]) if hunk[2] is not None else 1
            new_remaining = int(hunk[4]) if hunk[4] is not None else 1
            continue
        if old is None or not line or line.startswith("\\"):
            continue
        kind = line[0]
        if kind not in " +-":
            continue
        uses_old, uses_new = kind != "+", kind != "-"
        if uses_old and old_remaining <= 0 or uses_new and new_remaining <= 0:
            return False
        position = (old if uses_old else None, new if uses_new else None)
        if position == (old_line, new_line):
            return True
        old += uses_old
        new += uses_new
        old_remaining -= uses_old
        new_remaining -= uses_new
    return False


def preflight(api, comment):
    endpoint = mr_endpoint(comment)
    mr = api.api(endpoint)
    expected = select(comment, ("host", "project_id", "iid", *REFS))
    if mr_snapshot(api.host, mr) != expected:
        raise ReviewError("snapshot_changed", "MR snapshot differs from the approved comment")
    require(mr.get("state") in ("opened", "closed", "merged", "locked"), "Unknown MR state")
    versions = api.listing(endpoint + "/versions")
    require(bool(versions), "MR has no diff version")
    version = versions[0]
    require(isinstance(version, dict), "Invalid diff version")
    for key in REFS:
        if version.get(key.replace("_sha", "_commit_sha")) != comment[key]:
            raise ReviewError("snapshot_changed", "Latest diff version differs from approval")
    if comment["type"] == "行内":
        require(type(version.get("id")) is int, "Invalid diff version ID")
        detail = api.api(endpoint + f"/versions/{version['id']}")
        require(isinstance(detail, dict) and isinstance(detail.get("diffs"), list) and
                all(isinstance(diff, dict) for diff in detail["diffs"]), "Invalid diff detail")
        require(all(detail.get(key.replace("_sha", "_commit_sha")) == comment[key] for key in REFS),
                "Diff detail does not match approval")
        matches = [diff for diff in detail.get("diffs", [])
                   if diff.get("old_path") == comment["old_path"] and diff.get("new_path") == comment["new_path"]]
        require(len(matches) == 1, "Inline paths are not uniquely present in this diff")
        diff = matches[0]
        require(not diff.get("too_large") and not diff.get("collapsed") and
                isinstance(diff.get("diff"), str) and
                diff_has_position(diff["diff"], comment["old_line"], comment["new_line"]),
                "Inline line is unavailable or not present in this diff; no fallback performed")
    return mr.get("state")


def approval_check(request_path, approval_path, confirmed_digest):
    plan = preview(load_json(request_path))
    approval = load_json(approval_path)
    require(isinstance(approval, dict) and set(approval) == {"comment", "digest", "source", "approved_at"},
            "Approval must contain comment, digest, source and approved_at")
    require(approval["comment"] == plan["comment"] and
            approval["digest"] == plan["digest"] == confirmed_digest,
            "Request, approval or confirmed digest changed; obtain new approval")
    require(isinstance(approval["source"], str) and approval["source"].strip(), "Missing approval source")
    require(isinstance(approval["approved_at"], str), "Missing approval timestamp")
    timestamp = datetime.fromisoformat(approval["approved_at"])
    require(timestamp.tzinfo is not None, "Approval timestamp needs a timezone")
    return plan


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def safe_output_directory(path):
    path = Path(path).absolute()
    require(".." not in path.parts, "Output directory must not contain ..")
    for directory in (*reversed(path.parents), path):
        require(not directory.is_symlink(), "Output directory must not traverse symlinks")
        if not directory.exists():
            directory.mkdir(mode=0o700, exist_ok=True)
            sync_directory(directory.parent)
        require(directory.is_dir(), "Output path contains a non-directory")
    return path


def record_approval(request_path, approval_dir, confirmed_digest, source):
    plan = preview(load_json(request_path))
    require(plan["digest"] == confirmed_digest, "Request changed since approval; confirm it again")
    require(isinstance(source, str) and source.strip(), "Missing explicit user approval source")
    receipt = {"comment": plan["comment"], "digest": plan["digest"],
               "source": source, "approved_at": now()}
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    path = safe_output_directory(approval_dir) / f"{plan['comment']['id']}-{timestamp}.json"
    with path.open("x", encoding="utf-8") as stream:
        json.dump(receipt, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    sync_directory(path.parent)
    return {"approval": str(path), "digest": plan["digest"], "id": plan["comment"]["id"]}


def record_event(stream, event, **fields):
    stream.write(json.dumps({"time": now(), "event": event, **fields}, ensure_ascii=False) + "\n")
    stream.flush()
    os.fsync(stream.fileno())


def publish(request_path, approval_path, delivery_dir, confirmed_digest):
    plan = approval_check(request_path, approval_path, confirmed_digest)
    comment = plan["comment"]
    path = safe_output_directory(delivery_dir) / (comment["id"] + ".md")
    if path.exists() or path.is_symlink():
        raise ReviewError("delivery_exists", "Delivery record exists; inspect it, never blindly resend",
                          delivery=str(path))
    api = GitLab(comment["host"])
    state = preflight(api, comment)
    # Reload after remote checks; never submit content changed since confirmation.
    require(approval_check(request_path, approval_path, confirmed_digest) == plan,
            "Approved content changed during preflight")
    try:
        stream = path.open("x", encoding="utf-8")
    except FileExistsError:
        raise ReviewError("delivery_exists", "Another publisher already reserved this comment",
                          delivery=str(path)) from None
    with stream:
        record_event(stream, "sending", id=comment["id"], digest=plan["digest"],
                     target=select(comment, ("host", "project_id", "iid", *REFS)), mr_state=state)
        sync_directory(path.parent)
        try:
            response = api.api(plan["endpoint"], body=plan["payload"])
            require(isinstance(response, dict), "Unexpected comment response")
            record_event(stream, "response_received", response_id=response.get("id"))
            if comment["type"] == "行内":
                notes = response.get("notes", [])
                require(isinstance(notes, list) and len(notes) == 1 and isinstance(notes[0], dict),
                        "Unexpected discussion response")
                note = notes[0]
                discussion_id = response.get("id")
            else:
                note, discussion_id = response, None
            result = {"note_id": note.get("id"), "discussion_id": discussion_id,
                      "web_url": note.get("web_url"), "delivery": str(path)}
            record_event(stream, "created", **result)
            body = note.get("body")
            # GitLab may remove one final LF from the response body.
            removed_final_lf = comment["body"].endswith("\n") and body == comment["body"][:-1]
            require(type(note.get("id")) is int and note["id"] > 0 and
                    (body == comment["body"] or removed_final_lf) and not note.get("system", False),
                    "Created note does not match the approved body/type")
            if comment["type"] == "行内":
                require(discussion_id and note.get("type") == "DiffNote" and
                        isinstance(note.get("position"), dict) and
                        all(note["position"].get(key) == value
                            for key, value in plan["payload"]["position"].items()),
                        "Created inline note does not match the approved position")
                require(all(note["position"].get(key) == comment[key] for key in ("old_line", "new_line")),
                        "Created inline line differs from approval")
            else:
                require(not note.get("position") and note.get("type") != "DiffNote",
                        "Expected an ordinary note")
            current = mr_snapshot(api.host, api.api(mr_endpoint(comment)))
            if current != select(comment, ("host", "project_id", "iid", *REFS)):
                raise ReviewError("snapshot_changed", "MR changed after the comment was created")
            if removed_final_lf:
                result["body_final_lf_removed"] = True
            record_event(stream, "sent", **result)
            if comment["type"] == "行内":
                # Return suggestion content to the reviewer, not to the delivery log.
                result["suggestions"] = note.get("suggestions", [])
            return result
        except (ReviewError, OSError, ValueError, TypeError, KeyError) as error:
            code = error.code if isinstance(error, ReviewError) else "local_or_response_error"
            try:
                record_event(stream, "needs_confirmation", reason=code)
            except OSError:
                pass  # The durable 'sending' record already blocks any retry.
            details = error.details if isinstance(error, ReviewError) else {"exception": type(error).__name__}
            raise ReviewError("delivery_uncertain", "Stopped; inspect record and remote before any further delivery",
                              delivery=str(path), cause=code, request_error=details) from None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    command = commands.add_parser("preview", help="Local validation and exact payload; no API calls")
    command.add_argument("--request", required=True)
    command = commands.add_parser("record-approval", help="Record explicit user approval locally; no GitLab calls")
    command.add_argument("--request", required=True)
    command.add_argument("--approval-dir", required=True)
    command.add_argument("--confirmed-digest", required=True)
    command.add_argument("--source", required=True, help="Reference to the user's explicit approval")
    command = commands.add_parser("publish", help="One explicitly approved comment; never retries")
    command.add_argument("--request", required=True)
    command.add_argument("--approval", required=True)
    command.add_argument("--delivery-dir", required=True)
    command.add_argument("--confirmed-digest", required=True,
                         help="Digest explicitly confirmed for publication, not merely approval")
    args = parser.parse_args()
    try:
        if args.command == "preview":
            data = preview(load_json(args.request))
        elif args.command == "record-approval":
            data = record_approval(args.request, args.approval_dir, args.confirmed_digest, args.source)
        else:
            data = publish(args.request, args.approval, args.delivery_dir, args.confirmed_digest)
        output, status = {"ok": True, "data": data}, 0
    except ReviewError as error:
        output = {"ok": False, "error": {"code": error.code, "message": str(error), **error.details}}
        status = 1
    except (OSError, ValueError, TypeError, KeyError) as error:
        output = {"ok": False, "error": {"code": "invalid_local_data_or_response",
                  "message": "Check input files and response schema", "exception": type(error).__name__}}
        status = 1
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return status


if __name__ == "__main__":
    sys.exit(main())
