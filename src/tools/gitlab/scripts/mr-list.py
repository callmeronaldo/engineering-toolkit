#!/usr/bin/env python3
"""Query one page of merge requests through glab, optionally projecting fields."""

import argparse
import json
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", required=True)
    parser.add_argument("--page")
    parser.add_argument("--per-page", dest="per_page")
    parser.add_argument("--fields")
    args = parser.parse_args()

    command = ["glab", "mr", "list", "--output", "json", "--repo", args.repo]
    if args.page:
        command += ["--page", args.page]
    if args.per_page:
        command += ["--per-page", args.per_page]
    result = subprocess.run(command, capture_output=True, text=True)
    if result.stderr:
        sys.stderr.write(result.stderr)
    if result.returncode != 0:
        return result.returncode
    try:
        data = json.loads(result.stdout)
    except ValueError:
        print("glab returned invalid JSON", file=sys.stderr)
        return 1
    if args.fields is not None:
        fields = [name.strip() for name in args.fields.split(",") if name.strip()]
        if not fields:
            print("fields must list at least one key", file=sys.stderr)
            return 1
        items = data if isinstance(data, list) else [data]
        known = {key for item in items if isinstance(item, dict) for key in item}
        unknown = [name for name in fields if name not in known] if known else []
        if unknown:
            print(f"unknown fields: {', '.join(unknown)}", file=sys.stderr)
            return 1
        if isinstance(data, list):
            data = [{key: value for key, value in item.items() if key in fields}
                    if isinstance(item, dict) else item for item in data]
        elif isinstance(data, dict):
            data = {key: value for key, value in data.items() if key in fields}
    print(json.dumps(data, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
