#!/usr/bin/env python3
"""Summarize top-level Pi user messages within an explicit local-date range."""

import argparse
import json
import re
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo


CREDENTIAL = re.compile(
    r"(?:密码|口令|密钥|凭据)|"
    r"(?<![a-z0-9_])(?:password|passwd|token|secret|credentials?|api[_-]?key|access[_-]?key|"
    r"private[_-]?key|authorization)(?![a-z0-9_])|"
    r"(?<![a-z0-9_])(?:ak|sk|pwd)\s*[:=：]|(?<![a-z0-9_])bearer\s+\S+|(?<![a-z0-9_])sk-[a-z0-9_-]{8,}|"
    r"(?<![a-z0-9_./-])(?:root|admin(?:istrator)?|sa|postgres|mysql)/\S+|"
    r"https?://\S*[?@]\S*",
    re.IGNORECASE,
)


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", required=True, type=date.fromisoformat)
    parser.add_argument("--end", required=True, type=date.fromisoformat)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--timezone", required=True)
    parser.add_argument("--layout", choices=("grouped", "flat"), default="grouped")
    parser.add_argument("--max-text", type=int, default=300)
    parser.add_argument("--evidence", action="store_true", help="Return one record per session and local day")
    return parser.parse_args()


def parse_timestamp(value):
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("Timestamp needs a timezone")
    return result


def clean_text(text, max_text):
    text = re.sub(r"<skill\b[\s\S]*?</skill>", "", text)
    text = re.sub(r"\[skill\]", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+", " ", text).strip()
    if CREDENTIAL.search(text):
        return "[可能包含凭据的请求已省略]", True
    if len(text) <= max_text:
        return text, False
    half = max_text // 2
    return f"{text[:half]} … {text[-half:]}", False


def text_content(content):
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    return " ".join(item.get("text", "") for item in content
                    if isinstance(item, dict) and item.get("type") == "text"
                    and isinstance(item.get("text"), str))


def read_session(path, start_at, end_at, timezone, max_text):
    session = None
    by_date = defaultdict(list)
    errors = []
    redacted = 0
    try:
        with path.open(encoding="utf-8") as stream:
            for number, line in enumerate(stream, 1):
                if not line.strip():
                    continue
                try:
                    record = json.loads(line)
                    if not isinstance(record, dict):
                        raise ValueError("Expected record")
                    if record.get("type") == "session" and session is None:
                        session = record
                        continue
                    message = record.get("message", {})
                    if record.get("type") != "message" or not isinstance(message, dict) or message.get("role") != "user":
                        continue
                    event_time = parse_timestamp(record["timestamp"])
                    if not start_at <= event_time < end_at:
                        continue
                    text, omitted = clean_text(text_content(message.get("content")), max_text)
                    if text and text not in {"你好", "exit", "/quit", "/qyut", "/qiot"}:
                        by_date[event_time.astimezone(timezone).date().isoformat()].append(text)
                        redacted += omitted
                except (ValueError, TypeError, KeyError, AttributeError):
                    errors.append({"line": number, "reason": "invalid record or user-message timestamp"})
    except (OSError, UnicodeError):
        errors.append({"reason": "cannot read complete session file"})
    if not session:
        errors.append({"reason": "missing session header"})
        return [], errors, redacted
    started_at = None
    try:
        started_at = parse_timestamp(session["timestamp"]).astimezone(timezone).isoformat(timespec="seconds")
    except (ValueError, TypeError, KeyError, AttributeError):
        errors.append({"reason": "invalid session-start timestamp (not used for message filtering)"})
    return [{"date": day, "started_at": started_at, "cwd": session.get("cwd", ""),
             "session_id": session.get("id", ""), "prompts": prompts}
            for day, prompts in sorted(by_date.items())], errors, redacted


def main():
    args = parse_args()
    if args.end < args.start:
        raise SystemExit("--end must not be earlier than --start")
    if args.max_text < 20:
        raise SystemExit("--max-text must be at least 20")
    if not args.root.is_dir():
        raise SystemExit("Explicit Pi session root does not exist")
    root = args.root.resolve()
    timezone = ZoneInfo(args.timezone)
    start_at = datetime.combine(args.start, time.min, timezone)
    end_at = datetime.combine(args.end + timedelta(days=1), time.min, timezone)
    by_date = defaultdict(list)
    errors = []
    count = 0
    redacted = 0
    # A custom Pi session directory is flat; its subdirectories may contain forks.
    paths = []
    for source in sorted(root.iterdir()):
        if args.layout == "flat":
            if source.suffix == ".jsonl":
                paths.append(source)
        elif source.is_symlink():
            errors.append({"file": source.name, "reason": "linked source directory rejected"})
        elif source.is_dir():
            try:
                paths.extend(path for path in source.iterdir() if path.suffix == ".jsonl")
            except OSError:
                errors.append({"file": source.name, "reason": "cannot list source directory"})
    for path in sorted(paths):
        relative = str(path.relative_to(root))
        if path.is_symlink() or path.parent.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(root):
            errors.append({"file": relative, "reason": "non-regular or linked session source rejected"})
            continue
        rows, problems, omitted = read_session(path, start_at, end_at, timezone, args.max_text)
        errors.extend({"file": relative, **problem} for problem in problems)
        redacted += omitted
        count += bool(rows)
        for row in rows:
            by_date[row["date"]].append(row)
    coverage = {"complete": not errors and not redacted, "scope": "top-level user-message event timestamps",
                "layout": args.layout, "redacted_messages": redacted}
    start, end = args.start.isoformat(), args.end.isoformat()
    if args.evidence:
        output = {
            "source": "pi.activity", "identity": {"role": "user"},
            "period": {"startDate": start, "endDate": end, "timezone": args.timezone, "dateField": "timestamp"},
            "records": [row for day in sorted(by_date) for row in by_date[day]],
            "session_count": count, "coverage": coverage, "errors": [error["reason"] for error in errors],
            "limitations": ["identity-not-verified", "prompt-excerpts-only", "top-level-only",
                            "copied-sessions-not-deduplicated", "credential-detection-incomplete"],
        }
    else:
        coverage["errors"] = errors
        coverage["limitation"] = "Nested sessions and copied-session deduplication are not included; credential detection is incomplete."
        output = {
            "coverage": coverage,
            "period": {"start": start, "end": end, "timezone": args.timezone},
            "session_count": count,
            "days": [{"date": day, "sessions": rows} for day, rows in sorted(by_date.items())],
        }
    print(json.dumps(output, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
