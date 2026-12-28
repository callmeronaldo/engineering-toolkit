#!/usr/bin/env python3
"""Controlled single-field GitLab MR description update via glab."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import quote

# The CLI checks and binds gitlab as a required source before running this script.
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "gitlab" / "scripts"))
from mr import (
    GitLab as ReadGitLab,
    ReviewError,
    mr_endpoint,
    mr_snapshot,
    parse_mr_url,
    require,
)


HEX_SHA_RE = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})")
SHA256_RE = re.compile(r"[0-9a-f]{64}")
MR_STATES = ("opened", "closed", "merged", "locked")


class GitLab(ReadGitLab):
    def put(self, endpoint, body):
        command = [
            "glab", "api", "--hostname", self.host, "--method", "PUT",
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
                method="PUT",
                endpoint=endpoint,
            ) from None
        except OSError:
            raise ReviewError("glab_unavailable", "Could not execute glab") from None
        if result.returncode:
            status = re.search(r"HTTP[ /]+([45][0-9]{2})", result.stderr)
            raise ReviewError(
                "glab_failed",
                "glab failed; verify host, access and connectivity",
                method="PUT",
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
                method="PUT",
                endpoint=endpoint,
            ) from None
        return value


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def read_description_file(path):
    target = Path(path)
    require(target.is_file(), "descriptionFile must be a regular file")
    raw = target.read_bytes()
    require(len(raw) <= 16 * 1024 * 1024, "descriptionFile exceeds 16 MiB")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise ReviewError("invalid_input", "descriptionFile must be valid UTF-8") from None
    return raw, text


def validate_description(text):
    require(isinstance(text, str) and text.strip(), "Description must not be empty")
    require(
        not any(0xD800 <= ord(char) <= 0xDFFF for char in text),
        "Description contains unpaired surrogates",
    )
    require(
        not any(line.lstrip().startswith("/") for line in text.splitlines()),
        "Slash-leading lines may invoke GitLab quick actions",
    )
    return text


def normalize_description(value):
    if value is None:
        return ""
    require(isinstance(value, str), "MR description must be a string or null")
    return value


def update_description(
    url,
    description_file,
    expected_base_sha,
    expected_head_sha,
    expected_description_sha256,
    *,
    expected_start_sha=None,
    expected_state=None,
    project_id=None,
):
    host, project, iid = parse_mr_url(url)
    require(
        isinstance(expected_base_sha, str) and HEX_SHA_RE.fullmatch(expected_base_sha),
        "Invalid expectedBaseSha",
    )
    require(
        isinstance(expected_head_sha, str) and HEX_SHA_RE.fullmatch(expected_head_sha),
        "Invalid expectedHeadSha",
    )
    require(
        isinstance(expected_description_sha256, str)
        and SHA256_RE.fullmatch(expected_description_sha256),
        "Invalid expectedDescriptionSha256",
    )
    if expected_start_sha is not None:
        require(
            isinstance(expected_start_sha, str) and HEX_SHA_RE.fullmatch(expected_start_sha),
            "Invalid expectedStartSha",
        )
    if expected_state is not None:
        require(expected_state in MR_STATES, "Invalid expectedState")
    if project_id is not None:
        require(type(project_id) is int and project_id > 0, "projectId must be a positive integer")

    raw_new, new_desc = read_description_file(description_file)
    validate_description(new_desc)

    api = GitLab(host)
    mr = api.api(f"projects/{quote(project, safe='')}/merge_requests/{iid}")
    snapshot = mr_snapshot(host, mr)
    require(
        snapshot["iid"] == iid
        and parse_mr_url(mr.get("web_url", "")) == (host, project, iid),
        "Returned MR identity differs from the requested URL",
    )
    if project_id is not None and snapshot["project_id"] != str(project_id):
        raise ReviewError(
            "target_mismatch",
            "MR project_id differs from expected projectId",
            expected_project_id=project_id,
            actual_project_id=int(snapshot["project_id"]),
        )
    actual_state = mr.get("state")
    require(actual_state in MR_STATES, "Unknown MR state")
    if expected_state is not None and actual_state != expected_state:
        raise ReviewError(
            "state_changed",
            "MR state differs from expectedState",
            expected_state=expected_state,
            actual_state=actual_state,
        )
    if (
        snapshot["base_sha"] != expected_base_sha
        or snapshot["head_sha"] != expected_head_sha
        or (expected_start_sha is not None and snapshot["start_sha"] != expected_start_sha)
    ):
        raise ReviewError(
            "snapshot_changed",
            "MR diff_refs differ from approved snapshot",
            expected={
                "base_sha": expected_base_sha,
                "head_sha": expected_head_sha,
                **({"start_sha": expected_start_sha} if expected_start_sha else {}),
            },
            actual=snapshot,
        )

    current_desc = normalize_description(mr.get("description"))
    current_sha256 = sha256_text(current_desc)
    if current_sha256 != expected_description_sha256:
        raise ReviewError(
            "description_changed",
            "Current MR description differs from expectedDescriptionSha256; re-read before updating",
            expected_description_sha256=expected_description_sha256,
            actual_description_sha256=current_sha256,
        )

    if current_desc == new_desc:
        return {
            "updated": False,
            "unchanged": True,
            "mr_url": mr["web_url"],
            "project_id": snapshot["project_id"],
            "iid": snapshot["iid"],
            "state": actual_state,
            "snapshot": snapshot,
            "description_sha256": current_sha256,
        }

    reloaded_raw, _ = read_description_file(description_file)
    require(reloaded_raw == raw_new, "Approved descriptionFile changed during preflight")

    endpoint = mr_endpoint(snapshot)
    try:
        put_mr = api.put(endpoint, {"description": new_desc})
        require(isinstance(put_mr, dict), "Unexpected PUT MR response")
        put_snapshot = mr_snapshot(host, put_mr)
        require(
            parse_mr_url(put_mr.get("web_url", "")) == (host, project, iid)
            and put_snapshot["project_id"] == snapshot["project_id"]
            and put_snapshot["iid"] == snapshot["iid"],
            "PUT response identity differs from target MR",
        )
        put_desc = normalize_description(put_mr.get("description"))

        get_mr = api.api(endpoint)
        require(isinstance(get_mr, dict), "Unexpected GET read-back MR response")
        get_snapshot = mr_snapshot(host, get_mr)
        require(
            parse_mr_url(get_mr.get("web_url", "")) == (host, project, iid)
            and get_snapshot["project_id"] == snapshot["project_id"]
            and get_snapshot["iid"] == snapshot["iid"],
            "Read-back identity differs from target MR",
        )
        get_desc = normalize_description(get_mr.get("description"))

        exact = put_desc == new_desc and get_desc == new_desc
        trimmed = (
            new_desc.endswith("\n")
            and put_desc == new_desc.rstrip("\n")
            and get_desc == put_desc
        )
        if not (exact or trimmed):
            raise ReviewError(
                "readback_mismatch",
                "Saved description differs from approved content",
                expected_description_sha256=sha256_text(new_desc),
                put_description_sha256=sha256_text(put_desc),
                readback_description_sha256=sha256_text(get_desc),
            )
        if put_snapshot != snapshot or get_snapshot != snapshot:
            raise ReviewError(
                "snapshot_changed",
                "MR diff_refs changed while updating description",
                before=snapshot,
                after=get_snapshot,
            )
        return {
            "updated": True,
            "unchanged": False,
            "mr_url": get_mr["web_url"],
            "project_id": get_snapshot["project_id"],
            "iid": get_snapshot["iid"],
            "state": get_mr.get("state"),
            "snapshot": get_snapshot,
            "previous_description_sha256": current_sha256,
            "description_sha256": sha256_text(get_desc),
            "trailing_lf_removed": trimmed,
        }
    except (ReviewError, OSError, ValueError, TypeError, KeyError) as error:
        code = error.code if isinstance(error, ReviewError) else "local_or_response_error"
        details = error.details if isinstance(error, ReviewError) else {"exception": type(error).__name__}
        raise ReviewError(
            "update_uncertain",
            "Stopped; inspect remote MR description before retrying or rolling back",
            cause=code,
            request_error=details,
        ) from None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--description-file", required=True)
    parser.add_argument("--expected-base-sha", required=True)
    parser.add_argument("--expected-head-sha", required=True)
    parser.add_argument("--expected-description-sha256", required=True)
    parser.add_argument("--expected-start-sha")
    parser.add_argument("--expected-state", choices=MR_STATES)
    parser.add_argument("--project-id", type=int)
    args = parser.parse_args()
    try:
        data = update_description(
            args.url,
            args.description_file,
            args.expected_base_sha,
            args.expected_head_sha,
            args.expected_description_sha256,
            expected_start_sha=args.expected_start_sha,
            expected_state=args.expected_state,
            project_id=args.project_id,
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
