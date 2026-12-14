#!/usr/bin/env bash
# Compare HEAD with the live source branch without changing local Git state.
set -euo pipefail

fail() {
    printf 'error: %s\n' "$*" >&2
    exit 2
}

usage() {
    printf 'Usage: bash compare-refs.sh [REMOTE_NAME SOURCE_BRANCH]\n'
    printf 'Exit codes: 0 equal; 1 different; 2 unable to compare.\n'
}

if [[ ${1:-} == --help || ${1:-} == -h ]]; then
    usage
    exit 0
fi
[[ $# == 0 || $# == 2 ]] || { usage >&2; exit 2; }

git rev-parse --show-toplevel >/dev/null 2>&1 || fail 'Not in a Git working tree.'
branch=$(git symbolic-ref --quiet --short HEAD) || fail 'Detached HEAD; specify and verify the source branch first.'
local_sha=$(git rev-parse --verify 'HEAD^{commit}') || fail 'HEAD has no commit.'

if [[ $# == 2 ]]; then
    remote=$1
    source_branch=$2
else
    remote=$(git config --get "branch.${branch}.remote" || true)
    merge_ref=$(git config --get "branch.${branch}.merge" || true)
    [[ -n $remote && $merge_ref == refs/heads/* && $merge_ref != *$'\n'* ]] || \
        fail 'No unambiguous upstream; verify a remote and source branch, then pass both explicitly.'
    source_branch=${merge_ref#refs/heads/}
fi

[[ -n $remote && $remote != . && $remote != -* ]] || fail 'A named external remote is required.'
git remote get-url -- "$remote" >/dev/null 2>&1 || fail 'Unknown remote name.'
git check-ref-format "refs/heads/$source_branch" >/dev/null 2>&1 || fail 'Invalid source branch name.'

# Exact ref matching avoids stale tracking refs and unrelated branches.
remote_refs=$(git ls-remote --exit-code --heads -- "$remote" "refs/heads/$source_branch") || \
    fail 'Cannot read the live remote branch; check branch existence, connectivity, and access.'
remote_sha=$(printf '%s\n' "$remote_refs" | \
    awk -v ref="refs/heads/$source_branch" '$2 == ref {print $1}')
[[ $remote_sha =~ ^[0-9a-f]{40}$ || $remote_sha =~ ^[0-9a-f]{64}$ ]] || \
    fail 'The remote did not return one exact branch commit.'

# Detect a local commit or checkout change while the network request was running.
current_branch=$(git symbolic-ref --quiet --short HEAD) || fail 'HEAD changed during comparison.'
current_sha=$(git rev-parse --verify 'HEAD^{commit}') || fail 'HEAD changed during comparison.'
[[ $branch == "$current_branch" && $local_sha == "$current_sha" ]] || \
    fail 'The local branch or HEAD changed during comparison; compare again.'

printf 'local_branch\t%s\nremote\t%s\nsource_branch\t%s\nlocal_sha\t%s\nremote_sha\t%s\n' \
    "$branch" "$remote" "$source_branch" "$local_sha" "$remote_sha"
if [[ $local_sha == "$remote_sha" ]]; then
    printf 'comparison\tequal\n'
    exit 0
fi
printf 'comparison\tdifferent\n'
exit 1
