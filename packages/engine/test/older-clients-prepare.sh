#!/usr/bin/env bash
# Prepares the released apps' sources for older-clients.connected.ts and older-engine.connected.ts,
# from older-releases.json: for each pinned commit, only the four packages its engine client needs
# and `import`, which its engine needs too, read from the repository's remote into <dir>/<commit>,
# each checked to be exactly that commit. Nothing is written into the checkout this runs from.
#   bash packages/engine/test/older-clients-prepare.sh <dir> [remote]
# The remote defaults to the checkout's `origin`.
set -euo pipefail
dir="$1"
here="$(cd "$(dirname "$0")" && pwd)"
remote="${2:-$(git -C "$here" remote get-url origin)}"
commits="$(node -e 'for (const { commit } of require(process.argv[1])) console.log(commit)' "$here/older-releases.json")"
for commit in $commits; do
  into="$dir/$commit"
  rm -rf "$into"
  git init -q "$into"
  git -C "$into" remote add origin "$remote"
  git -C "$into" sparse-checkout set packages/agents packages/core packages/engine packages/engine-client packages/import
  git -C "$into" fetch -q --no-tags --depth=1 --filter=blob:none origin "$commit"
  git -C "$into" -c advice.detachedHead=false checkout -q FETCH_HEAD
  if [ "$(git -C "$into" rev-parse HEAD)" != "$commit" ]; then
    echo "Prepared $into is not $commit." >&2
    exit 1
  fi
done
