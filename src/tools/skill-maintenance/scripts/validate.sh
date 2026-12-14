#!/usr/bin/env bash
set -uo pipefail

usage() {
    cat <<'EOF'
Usage:
  validate.sh [--strict] [PATH]

PATH may be a skill directory, a SKILL.md file, a flat skills root, or the
toolkit tools root. When omitted, the bundled toolkit tools root is checked.
SKILL_CREATOR_DIR must point to a skill-creator with scripts/quick_validate.py.

Options:
  --strict    Treat recommendations and legacy-template warnings as failures
  -h, --help  Show this help
EOF
}

errors=0
warnings=0
strict=0

error() {
    printf 'ERROR: %s\n' "$*" >&2
    errors=$((errors + 1))
}

warn() {
    printf 'WARN:  %s\n' "$*" >&2
    warnings=$((warnings + 1))
}

metadata_value() {
    local file=$1
    local key=$2
    awk -v key="$key" '
        /^metadata:[[:space:]]*$/ { in_metadata = 1; next }
        in_metadata && /^[^[:space:]]/ { exit }
        in_metadata {
            line = $0
            sub(/^[[:space:]]+/, "", line)
            prefix = key ":"
            if (index(line, prefix) == 1) {
                sub("^" prefix "[[:space:]]*", "", line)
                gsub(/^["\047]|["\047]$/, "", line)
                print line
                exit
            }
        }
    ' "$file"
}

frontmatter_name() {
    awk '
        /^name:[[:space:]]*/ {
            line = $0
            sub(/^name:[[:space:]]*/, "", line)
            gsub(/^["\047]|["\047]$/, "", line)
            print line
            exit
        }
    ' "$1"
}

script_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
skill_dir=$(dirname -- "$script_dir")
skills_root=$(dirname -- "$skill_dir")
target=$skills_root
path_supplied=0

while (($# > 0)); do
    case "$1" in
        --strict)
            strict=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        --*)
            printf 'error: unknown option: %s\n' "$1" >&2
            usage >&2
            exit 2
            ;;
        *)
            ((path_supplied == 0)) || {
                printf 'error: only one PATH may be supplied\n' >&2
                exit 2
            }
            target=$1
            path_supplied=1
            shift
            ;;
    esac
done

target=$(realpath -m -- "$target")
quick_validator=${SKILL_CREATOR_DIR:+$SKILL_CREATOR_DIR/scripts/quick_validate.py}
if [[ -z $quick_validator || ! -f $quick_validator ]]; then
    printf 'error: quick validator not found; set SKILL_CREATOR_DIR to a valid skill-creator directory\n' >&2
    exit 2
fi

skill_files=()
if [[ -f $target ]]; then
    [[ $(basename -- "$target") == SKILL.md ]] || {
        printf 'error: file must be named SKILL.md: %s\n' "$target" >&2
        exit 2
    }
    skill_files+=("$target")
elif [[ -f $target/SKILL.md ]]; then
    skill_files+=("$target/SKILL.md")
elif [[ -d $target ]]; then
    while IFS= read -r file; do
        skill_files+=("$file")
    done < <(find "$target" -mindepth 2 -maxdepth 3 -type f \
        -name SKILL.md -print | sort)
else
    printf 'error: path does not exist: %s\n' "$target" >&2
    exit 2
fi

((${#skill_files[@]} > 0)) || {
    printf 'error: no SKILL.md files found under %s\n' "$target" >&2
    exit 2
}

names_file=$(mktemp)
trap 'rm -f -- "$names_file"' EXIT

for file in "${skill_files[@]}"; do
    dir=$(dirname -- "$file")
    dir_name=$(basename -- "$dir")
    printf 'Checking %s\n' "$file"

    if ! output=$(python3 "$quick_validator" "$dir" 2>&1); then
        error "$file: $output"
    fi

    name=$(frontmatter_name "$file")
    if [[ -z $name ]]; then
        error "$file: missing frontmatter name"
    else
        printf '%s\t%s\n' "$name" "$file" >> "$names_file"
        [[ $name == "$dir_name" ]] || \
            error "$file: name '$name' does not match directory '$dir_name'"
    fi

    if grep -q '^metadata:[[:space:]]*$' "$file"; then
        domain=$(metadata_value "$file" domain)
        kind=$(metadata_value "$file" kind)
        template_version=$(metadata_value "$file" template-version)

        [[ -n $domain ]] || warn "$file: metadata.domain is missing"
        case "$kind" in
            tool-adapter|workflow|review-writer|knowledge-reference) ;;
            '') warn "$file: metadata.kind is missing" ;;
            *) error "$file: unsupported metadata.kind '$kind'" ;;
        esac
        [[ -n $template_version ]] || warn "$file: metadata.template-version is missing"
    else
        warn "$file: template metadata is missing (legacy skill)"
    fi

    if grep -Eq '^[[:space:]]*<!--[[:space:]]*DRAFT:|\{\{[A-Z_]+\}\}' "$file"; then
        error "$file: unresolved template marker"
    fi

    lines=$(wc -l < "$file")
    ((lines <= 500)) || \
        warn "$file: $lines lines; move low-frequency detail to references/ (recommended maximum: 500)"

    while IFS= read -r heading; do
        [[ -n $heading ]] && warn "$file: empty section $heading"
    done < <(awk '
        function report_empty() {
            if (seen && !has_content) print heading
        }
        /^```|^~~~/ {
            in_fence = !in_fence
            if (seen) has_content = 1
            next
        }
        in_fence { next }
        /^##[[:space:]]+/ {
            report_empty()
            heading = $0
            seen = 1
            has_content = 0
            next
        }
        seen && /^[[:space:]]*$/ { next }
        seen && /^<!--[[:space:]]*/ { next }
        seen { has_content = 1 }
        END { report_empty() }
    ' "$file")

    while IFS= read -r link; do
        [[ -n $link ]] || continue
        link=${link%%#*}
        [[ -n $link ]] || continue
        case "$link" in
            http://*|https://*|mailto:*|/*) continue ;;
        esac
        [[ -e $dir/$link ]] || error "$file: missing local reference '$link'"
    done < <(awk '
        /^```|^~~~/ { in_fence = !in_fence; next }
        !in_fence { print }
    ' "$file" | grep -oE '\]\([^)]+\)' 2>/dev/null | \
        sed -E 's/^\]\(//; s/\)$//' || true)
done

while IFS= read -r duplicate; do
    [[ -n $duplicate ]] || continue
    files=$(awk -F '\t' -v name="$duplicate" '$1 == name { print $2 }' \
        "$names_file" | paste -sd ', ' -)
    error "duplicate skill name '$duplicate': $files"
done < <(cut -f1 "$names_file" | sort | uniq -d)

printf '\nChecked: %d skill(s); errors: %d; warnings: %d\n' \
    "${#skill_files[@]}" "$errors" "$warnings"

if ((errors > 0)); then
    exit 1
fi
if ((strict && warnings > 0)); then
    exit 1
fi
