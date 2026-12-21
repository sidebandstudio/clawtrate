#!/usr/bin/env bash
# One Windows beta build for the upgrade trial (.github/workflows/windows-beta-trial.yml): the
# result record of <run>'s <attempt>, a run of windows-beta.yml on main, and the installer that
# record names, downloaded by its artifact ID, checked against the record's digests and the
# artifact's own, and its build provenance verified. Writes windows-beta-result.json and the
# installer into <dir>.
#
#   .github/scripts/windows-trial-build.sh <run> <attempt> <dir>
set -euo pipefail
run=$1 attempt=$2 dir=$3
repo=$GITHUB_REPOSITORY
mkdir -p "$dir"

gh api "repos/$repo/actions/runs/$run" \
  --jq '[.path, .head_branch, .event, .repository.full_name] | @tsv' > "$dir/run.tsv"
expected=$(printf '%s\t%s\t%s\t%s' ".github/workflows/windows-beta.yml" main workflow_dispatch "$repo")
test "$(cat "$dir/run.tsv")" = "$expected" || {
  echo "::error::Run $run is not a Windows beta build from main."
  exit 1
}

# The run's artifacts, by name and ID, each from this run.
gh api --paginate "repos/$repo/actions/runs/$run/artifacts?per_page=100" \
  --jq '.artifacts[] | {id, name, digest, run: .workflow_run.id}' | jq -s . > "$dir/artifacts.json"
fetch() { # <artifact id> <zip>
  gh api "repos/$repo/actions/artifacts/$1/zip" > "$2"
  test "sha256:$(sha256sum "$2" | cut -d' ' -f1)" = \
    "$(jq -r --argjson id "$1" '.[] | select(.id == $id and .run == '"$run"') | .digest' "$dir/artifacts.json")"
}

record_id=$(jq -r --arg name "windows-beta-result-$attempt" '[.[] | select(.name == $name)] | if length == 1 then .[0].id else empty end' "$dir/artifacts.json")
test -n "$record_id" || {
  echo "::error::Run $run has no one record of attempt $attempt."
  exit 1
}
fetch "$record_id" "$dir/record.zip"
unzip -p "$dir/record.zip" windows-beta-result.json > "$dir/windows-beta-result.json"
jq -e '.verdict == "incomplete" and .installed != null' "$dir/windows-beta-result.json" > /dev/null

name=$(jq -r .installer.name "$dir/windows-beta-result.json")
artifact=$(jq -r '.artifacts[0].id' "$dir/windows-beta-result.json")
digest=$(jq -r '.artifacts[0].digest' "$dir/windows-beta-result.json")
fetch "$artifact" "$dir/installer.zip"
test "sha256:$(sha256sum "$dir/installer.zip" | cut -d' ' -f1)" = "sha256:${digest#sha256:}"
test "$(unzip -Z1 "$dir/installer.zip")" = "$name"
unzip -p "$dir/installer.zip" "$name" > "$dir/$name"
test "$(stat -c %s "$dir/$name")" = "$(jq -r .installer.size "$dir/windows-beta-result.json")"
test "$(sha256sum "$dir/$name" | cut -d' ' -f1)" = "$(jq -r .installer.sha256 "$dir/windows-beta-result.json")"

gh attestation verify "$dir/$name" --repo "$repo" --signer-workflow "$SIGNER_WORKFLOW" \
  --source-ref "$SOURCE_REF" --deny-self-hosted-runners > /dev/null
echo "Run $run attempt $attempt built $name, checked and attested."
