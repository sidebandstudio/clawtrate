#!/usr/bin/env bash
# Prepares the released apps' sources for older-clients.connected.ts and older-engine.connected.ts,
# from older-releases.json, and the released engines' for two-engines.connected.ts, from the list
# given: for each pinned commit, only the four packages its engine client needs and `import`, which
# its engine needs too, read from the repository's remote into <dir>/<commit>, each checked to be
# exactly that commit. Nothing is written into the checkout this runs from.
#   bash packages/engine/test/older-clients-prepare.sh <dir> [remote] [list]
# The remote defaults to the checkout's `origin`. A commit that can't be fetched ends it.
set -euo pipefail
dir="$1"
here="$(cd "$(dirname "$0")" && pwd)"
remote="${2:-$(git -C "$here" remote get-url origin)}"
list="$(realpath "${3:-$here/older-releases.json}")"
commits="$(node -e '
  const commits = require(process.argv[1]).map(({ commit }) => commit);
  for (const commit of new Set(commits)) console.log(commit);
' "$list")"
for commit in $commits; do
  into="$dir/$commit"
  rm -rf "$into"
  git init -q "$into"
  git -C "$into" remote add origin "$remote"
  git -C "$into" sparse-checkout set packages/agents packages/core packages/engine packages/engine-client packages/import
  if ! { git -C "$into" fetch -q --no-tags --depth=1 --filter=blob:none origin "$commit" &&
    git -C "$into" -c advice.detachedHead=false checkout -q FETCH_HEAD; }; then
    echo "Couldn't fetch the release pinned at $commit in $(basename "$list") from $remote. Nothing was checked against it." >&2
    exit 1
  fi
  if [ "$(git -C "$into" rev-parse HEAD)" != "$commit" ]; then
    echo "Prepared $into is not $commit." >&2
    exit 1
  fi
done
