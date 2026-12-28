#!/usr/bin/env python3
"""Controlled GitLab ordinary comment and discussion reply delivery via glab."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import quote, unquote, urlsplit

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from mr import (
    GitLab as ReadGitLab,
    ReviewError,
    mr_snapshot,
    now,
    require,
    validate_host,
)


HEX_SHA_RE = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})")
ID_RE = re.compile(r"[A-Za-z0-9_-]{1,128}")
VISIBILITIES = ("private", "internal", "public")


class GitLab(ReadGitLab):
    def post(self, endpoint, body):
        command = [
            "glab", "api", "--hostname", self.host, "--method", "POST",
            "--output", "json", endpoint, "--input", "-",
        ]
        env = os.environ.copy()
        env.pop("GLAB_DEBUG_HTTP", None)
        env.pop("DEBUG", None)
        try:
            result = subprocess.run(
                command,
                input=json.dumps(body, ensure_ascii=False),
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=120,
                env=env,
                check=False,
            )
        except subprocess.TimeoutExpired:
            raise ReviewError(
                "glab_timeout",
                "glab request timed out; no retry performed",
                method="POST",
                endpoint=endpoint,
            ) from None
        except OSError:
            raise ReviewError("glab_unavailable", "Could not execute glab") from None
        if result.returncode:
            status = re.search(r"HTTP[ /]+([45][0-9]{2})", result.stderr)
            raise ReviewError(
                "glab_failed",
                "glab failed; verify host, access and connectivity",
                method="POST",
                endpoint=endpoint,
                exit_code=result.returncode,
                http_status=int(status[1]) if status else None,
            )
        try:
            value = json.loads(result.stdout)
        except json.JSONDecodeError:
            raise ReviewError(
                "invalid_response",
                "glab did not return one JSON value",
                method="POST",
                endpoint=endpoint,
            ) from None
        return value


def parse_target_url(url):
    require(isinstance(url, str), "Expected a GitLab MR or Issue URL string")
    parsed = urlsplit(url)
    require(
        parsed.scheme == "https"
        and not parsed.username
        and not parsed.password
        and not parsed.query
        and not parsed.fragment,
        "Use a canonical HTTPS GitLab MR or Issue URL without credentials, query or fragment",
    )
    host = validate_host(parsed.netloc)
    match = re.fullmatch(r"/(.+)/-/(merge_requests|issues)/([1-9][0-9]*)/?", parsed.path)
    require(match is not None, "Expected /<project>/-/(merge_requests|issues)/<iid>")
    project, resource_type, iid = unquote(match[1]), match[2], match[3]
    require(
        all(part and part not in (".", "..") for part in project.split("/")),
        "Invalid project path",
    )
    require(not any(char in project for char in "?#\\\x00"), "Invalid project path")
    return host, project, resource_type, iid


def read_body_file(path):
    target = Path(path)
    require(target.is_file(), "Body file must be a regular file")
    raw = target.read_bytes()
    require(len(raw) <= 16 * 1024 * 1024, "Body file exceeds 16 MiB")
    try:
        body = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise ReviewError("invalid_input", "Body file must be valid UTF-8") from None
    return raw, body


def validate_body(body):
    require(isinstance(body, str) and body.strip(), "Comment body must not be empty")
    require(
        not any(line.lstrip().startswith("/") for line in body.splitlines()),
        "Slash-leading lines may invoke GitLab quick actions",
    )
    without_emoji = re.sub(r":[A-Za-z0-9_+-]+:|[#*0-9]\ufe0f?\u20e3", "", body)
    require(
        any(char.isalnum() for char in without_emoji),
        "Emoji/symbol-only comments are not supported",
    )
    require(
        not any(0xD800 <= ord(char) <= 0xDFFF for char in body),
        "Body contains unpaired surrogates",
    )
    return body


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def safe_output_directory(path):
    target = Path(path).absolute()
    require(".." not in target.parts, "Output directory must not contain ..")
    for directory in (*reversed(target.parents), target):
        require(not directory.is_symlink(), "Output directory must not traverse symlinks")
        if not directory.exists():
            directory.mkdir(mode=0o700, exist_ok=True)
            sync_directory(directory.parent)
        require(directory.is_dir(), "Output path contains a non-directory")
    return target


def open_exclusive_log(path):
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(path, flags, 0o600)
    return os.fdopen(fd, "w", encoding="utf-8")


def record_event(stream, event, **fields):
    stream.write(json.dumps({"time": now(), "event": event, **fields}, ensure_ascii=False) + "\n")
    stream.flush()
    os.fsync(stream.fileno())


def body_matches(expected, observed):
    if observed == expected:
        return True, False
    if expected.endswith("\n") and observed == expected[:-1]:
        return True, True
    return False, False


def deliver(
    mode,
    url,
    body_file,
    delivery_dir,
    delivery_id,
    *,
    discussion_id=None,
    project_id=None,
    expected_head_sha=None,
    expected_last_note_id=None,
    expected_project_visibility=None,
):
    require(mode in ("note", "reply"), "Mode must be note or reply")
    host, project, resource_type, iid = parse_target_url(url)
    require(isinstance(delivery_id, str) and ID_RE.fullmatch(delivery_id), "Invalid deliveryId")
    if mode == "reply":
        require(
            isinstance(discussion_id, str) and ID_RE.fullmatch(discussion_id),
            "Invalid discussionId",
        )
    else:
        require(discussion_id is None, "discussionId is only allowed for reply")
        require(expected_last_note_id is None, "expectedLastNoteId is only allowed for reply")
    if project_id is not None:
        require(type(project_id) is int and project_id > 0, "projectId must be a positive integer")
    if expected_head_sha is not None:
        require(resource_type == "merge_requests", "expectedHeadSha is only valid for merge requests")
        require(
            isinstance(expected_head_sha, str) and HEX_SHA_RE.fullmatch(expected_head_sha),
            "Invalid expectedHeadSha",
        )
    if expected_last_note_id is not None:
        require(
            type(expected_last_note_id) is int and expected_last_note_id > 0,
            "expectedLastNoteId must be a positive integer",
        )
    if expected_project_visibility is not None:
        require(
            expected_project_visibility in VISIBILITIES,
            "expectedProjectVisibility must be private, internal or public",
        )

    raw_body, body = read_body_file(body_file)
    validate_body(body)
    body_sha256 = hashlib.sha256(raw_body).hexdigest()

    record_dir = safe_output_directory(delivery_dir)
    record_path = record_dir / f"{delivery_id}.jsonl"
    if record_path.exists() or record_path.is_symlink():
        raise ReviewError(
            "delivery_exists",
            "Delivery record exists; inspect it, never blindly resend",
            delivery=str(record_path),
        )

    api = GitLab(host)
    target_endpoint = f"projects/{quote(project, safe='')}/{resource_type}/{iid}"
    target_obj = api.api(target_endpoint)
    require(isinstance(target_obj, dict), "Expected target MR or Issue object")
    actual_project_id = target_obj.get("project_id")
    actual_iid = target_obj.get("iid")
    require(type(actual_project_id) is int and actual_project_id > 0, "Missing target project_id")
    require(type(actual_iid) is int and str(actual_iid) == iid, "Returned target iid differs from URL")
    require(
        parse_target_url(target_obj.get("web_url", "")) == (host, project, resource_type, iid),
        "Returned target identity differs from the requested URL",
    )
    if project_id is not None and actual_project_id != project_id:
        raise ReviewError(
            "target_mismatch",
            "Target project_id differs from expected projectId",
            expected_project_id=project_id,
            actual_project_id=actual_project_id,
        )

    project_visibility = None
    if expected_project_visibility is not None:
        project_obj = api.api(f"projects/{actual_project_id}")
        require(isinstance(project_obj, dict), "Expected project object")
        project_visibility = project_obj.get("visibility")
        if project_visibility != expected_project_visibility:
            raise ReviewError(
                "visibility_mismatch",
                "Project visibility differs from expectedProjectVisibility",
                expected=expected_project_visibility,
                actual=project_visibility,
            )

    if expected_head_sha is not None:
        snapshot = mr_snapshot(host, target_obj)
        if snapshot["head_sha"] != expected_head_sha:
            raise ReviewError(
                "snapshot_changed",
                "MR head_sha differs from expectedHeadSha",
                expected_head_sha=expected_head_sha,
                actual_head_sha=snapshot["head_sha"],
            )

    numeric_target = f"projects/{actual_project_id}/{resource_type}/{iid}"
    if mode == "reply":
        discussion_endpoint = f"{numeric_target}/discussions/{discussion_id}"
        discussion = api.api(discussion_endpoint)
        require(
            isinstance(discussion, dict)
            and discussion.get("id") == discussion_id
            and isinstance(discussion.get("notes"), list)
            and len(discussion["notes"]) > 0,
            "Target discussion was not found or has no notes",
        )
        note_ids = []
        for existing in discussion["notes"]:
            require(
                isinstance(existing, dict) and type(existing.get("id")) is int and existing["id"] > 0,
                "Malformed note in target discussion",
            )
            if existing.get("internal") is True or existing.get("confidential") is True:
                raise ReviewError(
                    "visibility_mismatch",
                    "Target discussion contains internal or confidential notes; refusing non-internal reply",
                    discussion_id=discussion_id,
                )
            note_ids.append(existing["id"])
        if expected_last_note_id is not None and max(note_ids) != expected_last_note_id:
            raise ReviewError(
                "discussion_changed",
                "Target discussion received newer notes since review",
                expected_last_note_id=expected_last_note_id,
                actual_last_note_id=max(note_ids),
            )
        post_endpoint = f"{discussion_endpoint}/notes"
    else:
        post_endpoint = f"{numeric_target}/notes"

    reloaded_raw, _ = read_body_file(body_file)
    require(reloaded_raw == raw_body, "Approved bodyFile changed during preflight")

    try:
        stream = open_exclusive_log(record_path)
    except FileExistsError:
        raise ReviewError(
            "delivery_exists",
            "Another publisher already reserved this deliveryId",
            delivery=str(record_path),
        ) from None

    target_meta = {
        "host": host,
        "project_id": str(actual_project_id),
        "resource": resource_type,
        "iid": iid,
        **({"discussion_id": discussion_id} if mode == "reply" else {}),
        **({"expected_head_sha": expected_head_sha} if expected_head_sha else {}),
    }

    with stream:
        record_event(
            stream,
            "sending",
            delivery_id=delivery_id,
            mode=mode,
            body_sha256=body_sha256,
            target=target_meta,
        )
        sync_directory(record_dir)
        try:
            response = api.post(post_endpoint, {"body": body})
            require(isinstance(response, dict), "Unexpected comment response")
            note_id = response.get("id")
            record_event(stream, "response_received", note_id=note_id)
            require(type(note_id) is int and note_id > 0, "Invalid note id in response")
            require(not response.get("system", False), "Created note must not be a system note")
            matched, lf_removed = body_matches(body, response.get("body"))
            require(matched, "Created note body does not match approved body")
            if mode == "note":
                require(
                    not response.get("position") and response.get("type") != "DiffNote",
                    "Expected an ordinary note, not a diff note",
                )
            result = {
                "mode": mode,
                "host": host,
                "project_id": str(actual_project_id),
                "resource": resource_type,
                "iid": iid,
                "note_id": note_id,
                "discussion_id": discussion_id if mode == "reply" else None,
                "web_url": response.get("web_url"),
                "internal": bool(response.get("internal", False)),
                "confidential": bool(response.get("confidential", False)),
                "delivery": str(record_path),
                "body_sha256": body_sha256,
            }
            if project_visibility is not None:
                result["project_visibility"] = project_visibility
            record_event(
                stream,
                "created",
                note_id=note_id,
                discussion_id=result["discussion_id"],
                web_url=result["web_url"],
            )

            # Read back the created note from GitLab to verify persistence.
            if mode == "reply":
                readback_disc = api.api(f"{numeric_target}/discussions/{discussion_id}")
                require(
                    isinstance(readback_disc, dict)
                    and readback_disc.get("id") == discussion_id
                    and isinstance(readback_disc.get("notes"), list),
                    "Discussion read-back failed",
                )
                found = [item for item in readback_disc["notes"] if isinstance(item, dict) and item.get("id") == note_id]
                require(len(found) == 1, "Created reply was not found in target discussion on read-back")
                persisted = found[0]
            else:
                persisted = api.api(f"{numeric_target}/notes/{note_id}")
                require(
                    isinstance(persisted, dict) and persisted.get("id") == note_id,
                    "Created note read-back failed",
                )
            require(not persisted.get("system", False), "Persisted note is unexpectedly a system note")
            rb_matched, rb_lf_removed = body_matches(body, persisted.get("body"))
            require(rb_matched, "Persisted note body does not match approved body")
            if persisted.get("web_url") and not result["web_url"]:
                result["web_url"] = persisted.get("web_url")
            result["internal"] = bool(persisted.get("internal", result["internal"]))
            result["confidential"] = bool(persisted.get("confidential", result["confidential"]))

            if expected_head_sha is not None:
                after_mr = api.api(numeric_target)
                after_snapshot = mr_snapshot(host, after_mr)
                if after_snapshot["head_sha"] != expected_head_sha:
                    raise ReviewError(
                        "snapshot_changed",
                        "MR head_sha changed after the comment was created",
                        expected_head_sha=expected_head_sha,
                        actual_head_sha=after_snapshot["head_sha"],
                    )

            if lf_removed or rb_lf_removed:
                result["body_final_lf_removed"] = True
            record_event(
                stream,
                "sent",
                note_id=note_id,
                discussion_id=result["discussion_id"],
                web_url=result["web_url"],
                **({"body_final_lf_removed": True} if result.get("body_final_lf_removed") else {}),
            )
            return result
        except (ReviewError, OSError, ValueError, TypeError, KeyError) as error:
            code = error.code if isinstance(error, ReviewError) else "local_or_response_error"
            try:
                record_event(stream, "needs_confirmation", reason=code)
            except OSError:
                pass
            details = error.details if isinstance(error, ReviewError) else {"exception": type(error).__name__}
            raise ReviewError(
                "delivery_uncertain",
                "Stopped; inspect delivery record and remote target before any further delivery",
                delivery=str(record_path),
                cause=code,
                request_error=details,
            ) from None


def add_common_arguments(parser):
    parser.add_argument("--url", required=True)
    parser.add_argument("--body-file", required=True)
    parser.add_argument("--delivery-dir", required=True)
    parser.add_argument("--delivery-id", required=True)
    parser.add_argument("--project-id", type=int)
    parser.add_argument("--expected-head-sha")
    parser.add_argument("--expected-project-visibility", choices=VISIBILITIES)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="mode", required=True)

    note_cmd = subparsers.add_parser("note", help="Post an ordinary MR or Issue comment")
    add_common_arguments(note_cmd)

    reply_cmd = subparsers.add_parser("reply", help="Reply to an existing MR or Issue discussion")
    add_common_arguments(reply_cmd)
    reply_cmd.add_argument("--discussion-id", required=True)
    reply_cmd.add_argument("--expected-last-note-id", type=int)

    args = parser.parse_args()
    try:
        data = deliver(
            args.mode,
            args.url,
            args.body_file,
            args.delivery_dir,
            args.delivery_id,
            discussion_id=getattr(args, "discussion_id", None),
            project_id=args.project_id,
            expected_head_sha=args.expected_head_sha,
            expected_last_note_id=getattr(args, "expected_last_note_id", None),
            expected_project_visibility=args.expected_project_visibility,
        )
        output, status = {"ok": True, "data": data}, 0
    except ReviewError as error:
        output = {"ok": False, "error": {"code": error.code, "message": str(error), **error.details}}
        status = 1
    except (OSError, ValueError, TypeError, KeyError) as error:
        output = {
            "ok": False,
            "error": {
                "code": "invalid_local_data_or_response",
                "message": "Check input files and response schema",
                "exception": type(error).__name__,
            },
        }
        status = 1
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return status


if __name__ == "__main__":
    sys.exit(main())
