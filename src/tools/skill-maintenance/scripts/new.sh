#!/usr/bin/env bash
set -euo pipefail

usage() {
    cat <<'EOF'
Usage:
  new.sh --name NAME --kind KIND --description TEXT [options]

Required:
  --name NAME          Skill name and directory name (lowercase letters,
                       digits, and hyphens only)
  --kind KIND          tool-adapter | workflow | review-writer |
                       knowledge-reference
  --description TEXT   What the skill does and when to use it

Options:
  --title TEXT         Markdown title; defaults to NAME with hyphens as spaces
  --root DIR           Required output root; never defaults to an installed tool
  -h, --help           Show this help

The command refuses to overwrite an existing path. Generated files contain
DRAFT markers that must be resolved before strict validation passes.
EOF
}

fail() {
    printf 'error: %s\n' "$*" >&2
    exit 1
}

script_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
skill_dir=$(dirname -- "$script_dir")
name=''
kind=''
description=''
title=''
root=''

while (($# > 0)); do
    case "$1" in
        --name)
            (($# >= 2)) || fail '--name requires a value'
            name=$2
            shift 2
            ;;
        --kind)
            (($# >= 2)) || fail '--kind requires a value'
            kind=$2
            shift 2
            ;;
        --description)
            (($# >= 2)) || fail '--description requires a value'
            description=$2
            shift 2
            ;;
        --title)
            (($# >= 2)) || fail '--title requires a value'
            title=$2
            shift 2
            ;;
        --root)
            (($# >= 2)) || fail '--root requires a value'
            root=$2
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            fail "unknown argument: $1"
            ;;
    esac
done

[[ -n $name ]] || fail '--name is required'
[[ -n $kind ]] || fail '--kind is required'
[[ -n $description ]] || fail '--description is required'
[[ -n $root ]] || fail '--root is required'
[[ $name =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || \
    fail 'NAME must use lowercase letters, digits, and single hyphens'
((${#name} <= 64)) || fail 'NAME must not exceed 64 characters'

case "$kind" in
    tool-adapter|workflow|review-writer|knowledge-reference) ;;
    *) fail "unsupported KIND: $kind" ;;
esac

[[ $description != *$'\n'* && $description != *$'\r'* ]] || \
    fail 'DESCRIPTION must be one line'
(($(printf '%s' "$description" | wc -m) <= 1024)) || \
    fail 'DESCRIPTION must not exceed 1024 characters'

if [[ -z $title ]]; then
    title=${name//-/ }
fi
[[ $title != *$'\n'* && $title != *$'\r'* ]] || fail 'TITLE must be one line'

root=$(realpath -m -- "$root")
[[ -d $root ]] || fail "skills root does not exist: $root"
target=$root/$name
template=$skill_dir/assets/templates/$kind.md.tmpl

[[ -f $template ]] || fail "template not found: $template"
[[ ! -e $target ]] || fail "target already exists: $target"
command -v python3 >/dev/null 2>&1 || fail 'python3 is required'

tmp_file=$(mktemp "$root/.toolkit-skill.XXXXXX")
trap 'rm -f -- "$tmp_file"' EXIT
NAME=$name KIND=$kind DESCRIPTION=$description TITLE=$title \
    python3 - "$template" "$tmp_file" <<'PY'
import json
import os
import sys
from pathlib import Path

source = Path(sys.argv[1]).read_text()
replacements = {
    "{{NAME}}": os.environ["NAME"],
    "{{KIND}}": os.environ["KIND"],
    "{{DESCRIPTION}}": json.dumps(
        os.environ["DESCRIPTION"], ensure_ascii=False
    ),
    "{{TITLE}}": os.environ["TITLE"],
}
for marker, value in replacements.items():
    source = source.replace(marker, value)
Path(sys.argv[2]).write_text(source)
PY
mkdir -- "$target"
mv -- "$tmp_file" "$target/SKILL.md"
trap - EXIT

cat <<EOF
Created draft: $target/SKILL.md
Template: $kind

Next steps:
  1. Replace every <!-- DRAFT: ... --> marker and delete unused sections.
  2. Add references/, scripts/, or assets/ only when needed.
  3. Validate with toolkit run skill-maintenance validate-skills (strict: true).
  4. For high-risk or complex Skills, use skill-creator to compare behavior.
EOF
