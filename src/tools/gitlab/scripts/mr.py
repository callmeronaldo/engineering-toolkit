#!/usr/bin/env python3
"""Read an MR snapshot, commits and comments through glab."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from urllib.parse import quote, unquote, urlsplit


REFS = ("base_sha", "start_sha", "head_sha")
MR_FIELDS = (
    "id", "iid", "project_id", "web_url", "title", "description", "state",
    "source_project_id", "source_branch", "target_project_id", "target_branch",
    "diff_refs", "updated_at",
)
NOTE_FIELDS = (
    "id", "body", "author", "system", "created_at", "updated_at", "resolved", "resolvable",
    "type", "position", "suggestions", "noteable_id", "noteable_iid", "web_url",
)


class ReviewError(Exception):
    def __init__(self, code, message, **details):
        super().__init__(message)
        self.code = code
        self.details = details


def require(condition, message):
    if not condition:
        raise ReviewError("invalid_input", message)


def now():
    return datetime.now(timezone.utc).isoformat()


def select(value, fields):
    return {key: value[key] for key in fields if key in value}


def validate_host(host):
    require(isinstance(host, str) and re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9.-]*(?::[0-9]+)?", host), "Invalid GitLab host")
    parsed = urlsplit("https://" + host)
    require(parsed.port is None or 0 < parsed.port < 65536, "Invalid host port")
    return host


def parse_mr_url(url):
    require(isinstance(url, str), "Expected an MR URL string")
    parsed = urlsplit(url)
    require(parsed.scheme == "https" and not parsed.username and not parsed.password,
            "Use an HTTPS MR URL without credentials")
    host = validate_host(parsed.netloc)
    match = re.fullmatch(r"/(.+)/-/merge_requests/([1-9][0-9]*)/?", parsed.path)
    require(match is not None, "Expected /<project>/-/merge_requests/<iid>")
    project, iid = unquote(match[1]), match[2]
    require(all(part and part not in (".", "..") for part in project.split("/")),
            "Invalid project path")
    require(not any(char in project for char in "?#\\\x00"), "Invalid project path")
    return host, project, iid


class GitLab:
    def __init__(self, host):
        self.host = validate_host(host)

    def api(self, endpoint, *, paginate=False):
        command = ["glab", "api", "--hostname", self.host, "--method", "GET",
                   "--output", "json", endpoint]
        if paginate:
            command.append("--paginate")
        env = os.environ.copy()
        # Debug HTTP output can contain credentials and comment bodies.
        env.pop("GLAB_DEBUG_HTTP", None)
        env.pop("DEBUG", None)
        try:
            result = subprocess.run(
                command, input=None, capture_output=True, text=True, encoding="utf-8",
                timeout=120, env=env, check=False,
            )
        except subprocess.TimeoutExpired:
            raise ReviewError("glab_timeout", "glab request timed out; no retry performed",
                              method="GET", endpoint=endpoint) from None
        except OSError:
            raise ReviewError("glab_unavailable", "Could not execute glab") from None
        if result.returncode:
            # Do not echo arbitrary stderr: debug/proxy failures may expose secrets.
            status = re.search(r"HTTP[ /]+([45][0-9]{2})", result.stderr)
            raise ReviewError("glab_failed", "glab failed; verify host, access and connectivity",
                              method="GET", endpoint=endpoint, exit_code=result.returncode,
                              http_status=int(status[1]) if status else None)
        try:
            value = json.loads(result.stdout)
        except json.JSONDecodeError:
            raise ReviewError("invalid_response", "glab did not return one JSON value",
                              method="GET", endpoint=endpoint) from None
        if paginate and not isinstance(value, list):
            raise ReviewError("invalid_response", "Expected a paginated JSON array",
                              endpoint=endpoint)
        return value

    def listing(self, endpoint):
        return self.api(endpoint + "?per_page=100", paginate=True)


def mr_snapshot(host, mr):
    require(isinstance(mr, dict), "Expected MR object")
    for key in ("project_id", "iid"):
        require(type(mr.get(key)) is int and mr[key] > 0, "Missing MR " + key)
    refs = mr.get("diff_refs") or {}
    require(isinstance(refs, dict), "Invalid MR diff_refs")
    for key in REFS:
        require(isinstance(refs.get(key), str) and
                re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", refs[key]),
                "MR has no usable " + key)
    return {"host": host, "project_id": str(mr["project_id"]), "iid": str(mr["iid"]),
            **select(refs, REFS)}


def mr_endpoint(snapshot):
    return f"projects/{snapshot['project_id']}/merge_requests/{snapshot['iid']}"


def fetch_snapshot(url):
    host, project, iid = parse_mr_url(url)
    api = GitLab(host)
    mr = api.api(f"projects/{quote(project, safe='')}/merge_requests/{iid}")
    snapshot = mr_snapshot(host, mr)
    require(snapshot["iid"] == iid and
            parse_mr_url(mr.get("web_url", "")) == (host, project, iid),
            "Returned MR identity differs from the requested URL")
    description = mr.get("description")
    if description is None:
        description = ""
    require(isinstance(description, str), "Invalid MR description")
    description_sha256 = hashlib.sha256(description.encode("utf-8")).hexdigest()
    return api, {
        "snapshot": snapshot,
        "mr": select(mr, MR_FIELDS),
        "description_sha256": description_sha256,
    }


def collect(url):
    started_at = now()
    api, data = fetch_snapshot(url)
    data.update(started_at=started_at, complete=False, sources={}, comments=[])
    endpoint = mr_endpoint(data["snapshot"])
    comments = {}
    try:
        commits = api.listing(endpoint + "/commits")
        require(all(isinstance(commit, dict) and commit.get("id") for commit in commits),
                "Malformed commit list")
        data["commits"] = [select(commit, (
            "id", "title", "message", "parent_ids", "created_at", "web_url",
        )) for commit in commits]
        data["sources"]["commits"] = {"complete": True, "count": len(commits)}
        discussions = api.listing(endpoint + "/discussions")
        for discussion in discussions:
            require(isinstance(discussion, dict) and discussion.get("id") and
                    isinstance(discussion.get("notes"), list), "Malformed discussion")
            for note in discussion["notes"]:
                require(isinstance(note, dict) and type(note.get("id")) is int, "Malformed note")
                comments[note["id"]] = {
                    **select(note, NOTE_FIELDS), "discussion_id": discussion["id"],
                    "individual_note": discussion.get("individual_note"),
                }
        data["comments"] = list(comments.values())
        data["sources"]["discussions"] = {"complete": True, "count": len(discussions)}
        notes = api.listing(endpoint + "/notes")
        for note in notes:
            require(isinstance(note, dict) and type(note.get("id")) is int, "Malformed note")
            # The two endpoints are not atomic; retain discussion metadata, use later note fields.
            comments[note["id"]] = {**comments.get(note["id"], {}), **select(note, NOTE_FIELDS)}
        data["comments"] = list(comments.values())
        data["sources"]["notes"] = {"complete": True, "count": len(notes)}
        current = mr_snapshot(api.host, api.api(endpoint))
        data["current_snapshot"] = current
        if current != data["snapshot"]:
            raise ReviewError("snapshot_changed", "MR changed during collection")
        data["complete"] = True
        data["finished_at"] = now()
        return data
    except ReviewError as error:
        data["finished_at"] = now()
        error.details["partial"] = data
        raise


def comment_evidence(data, error=None):
    records = []
    for note in data.get("comments", []):
        author = note.get("author")
        records.append({
            "noteId": note["id"], "discussionId": note.get("discussion_id"),
            "authorId": author.get("id") if isinstance(author, dict) else None,
            "createdAt": note.get("created_at"), "updatedAt": note.get("updated_at"),
            "system": note.get("system"), "resolved": note.get("resolved"),
        })
    return {
        "source": "gitlab.mr-comments", "identity": data.get("snapshot"), "period": None,
        "records": records,
        "coverage": {"scope": "visible-mr-comments", "complete": not error and data.get("complete", False),
                     "sources": data.get("sources", {})},
        "limitations": ["single-mr-only", "non-atomic-pagination", "not-period-filtered"],
        "errors": [error] if error else [],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("snapshot", "collect"):
        command = commands.add_parser(name)
        command.add_argument("mr_url")
        if name == "collect":
            command.add_argument("--evidence", action="store_true", help="Return only comment evidence metadata")
    args = parser.parse_args()
    try:
        data = fetch_snapshot(args.mr_url)[1] if args.command == "snapshot" else collect(args.mr_url)
        output, status = {"ok": True, "data": data}, 0
    except ReviewError as error:
        output = {"ok": False, "error": {"code": error.code, "message": str(error), **error.details}}
        status = 1
    except (OSError, ValueError, TypeError, KeyError) as error:
        output = {"ok": False, "error": {"code": "invalid_local_data_or_response",
                  "message": "Check input files and response schema", "exception": type(error).__name__}}
        status = 1
    if args.command == "collect" and args.evidence:
        if status:
            error = output["error"]
            output = comment_evidence(error.get("partial", {}), error["code"])
        else:
            output = comment_evidence(data)
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return status


if __name__ == "__main__":
    sys.exit(main())
