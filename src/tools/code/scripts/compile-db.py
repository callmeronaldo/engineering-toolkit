#!/usr/bin/env python3
"""Print compile databases containing an exact source path; never run their commands."""
import argparse
import json
import os
from pathlib import Path


def raise_error(error):
    raise error


def contains(db, target):
    with db.open('rb') as f:
        entries = json.load(f)
    if not isinstance(entries, list):
        raise ValueError(f'{db}: expected an array')
    found = False
    for i, entry in enumerate(entries):
        if not isinstance(entry, dict) or not all(isinstance(entry.get(k), str) and entry[k]
                                                  for k in ('directory', 'file')):
            raise ValueError(f'{db}: invalid directory/file in entry {i}')
        path = db.parent / entry['directory'] / entry['file']
        if path.resolve() == target:
            found = True
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='source path, relative to current directory or absolute')
    parser.add_argument('roots', type=Path, nargs='+', help='build directories to search recursively')
    args = parser.parse_args()
    matches = set()
    try:
        target = args.source.resolve(strict=True)
        if not target.is_file():
            parser.error('source must be a file')
        for root in args.roots:
            if not root.is_dir():
                parser.error(f'not a directory: {root}')
            for folder, dirs, files in os.walk(root, onerror=raise_error):
                if '.git' in dirs:
                    dirs.remove('.git')
                if 'compile_commands.json' in files:
                    db = Path(folder).absolute() / 'compile_commands.json'
                    if not db.is_file():
                        parser.error(f'{db}: not a regular file')
                    try:
                        matched = contains(db, target)
                    except (json.JSONDecodeError, UnicodeError):
                        parser.error(f'{db}: invalid JSON')
                    if matched:
                        matches.add(db)
    except (OSError, ValueError, RuntimeError) as e:
        parser.error(str(e))
    print(json.dumps(sorted(map(str, matches))))
    return 0 if matches else 1


if __name__ == '__main__':
    raise SystemExit(main())
