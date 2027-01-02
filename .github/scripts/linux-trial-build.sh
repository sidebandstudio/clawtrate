#!/usr/bin/env bash
# One Linux beta build for the upgrade trial (.github/workflows/linux-beta-trial.yml): the result
# record of <run>'s <attempt>, a run of linux-beta.yml on main, and the two packages that record
# names, downloaded by their artifact ID, checked against the record's digests and the artifact's
# own, and their build provenance verified. Writes linux-beta-result.json and the packages into
# <dir>.
#
#   .github/scripts/linux-trial-build.sh <run> <attempt> <dir>
set -euo pipefail
run=$1 attempt=$2 dir=$3
repo=$GITHUB_REPOSITORY
mkdir -p "$dir"

gh api "repos/$repo/actions/runs/$run" \
  --jq '[.path, .head_branch, .event, .repository.full_name] | @tsv' > "$dir/run.tsv"
expected=$(printf '%s\t%s\t%s\t%s' ".github/workflows/linux-beta.yml" main workflow_dispatch "$repo")
test "$(cat "$dir/run.tsv")" = "$expected" || {
  echo "::error::Run $run is not a Linux beta build from main."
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

record_id=$(jq -r --arg name "linux-beta-result-$attempt" '[.[] | select(.name == $name)] | if length == 1 then .[0].id else empty end' "$dir/artifacts.json")
test -n "$record_id" || {
  echo "::error::Run $run has no one record of attempt $attempt."
  exit 1
}
fetch "$record_id" "$dir/record.zip"
unzip -p "$dir/record.zip" linux-beta-result.json > "$dir/linux-beta-result.json"
jq -e '.verdict == "passed" and (.artifacts | length) == 1 and (.packages | length) == 2' \
  "$dir/linux-beta-result.json" > /dev/null

artifact=$(jq -r '.artifacts[0].id' "$dir/linux-beta-result.json")
digest=$(jq -r '.artifacts[0].digest' "$dir/linux-beta-result.json")
fetch "$artifact" "$dir/packages.zip"
test "sha256:$(sha256sum "$dir/packages.zip" | cut -d' ' -f1)" = "sha256:${digest#sha256:}"
test "$(unzip -Z1 "$dir/packages.zip" | sort)" = "$(jq -r '.packages[].name' "$dir/linux-beta-result.json" | sort)"
jq -r '.packages[] | [.name, .size, .sha256] | @tsv' "$dir/linux-beta-result.json" > "$dir/packages.tsv"
while IFS=$'\t' read -r name size sha256; do
  [[ "$name" =~ ^clawtrate_[0-9]+\.[0-9]+\.[0-9]+_(amd64|arm64)\.deb$ ]]
  unzip -p "$dir/packages.zip" "$name" > "$dir/$name"
  test "$(stat -c %s "$dir/$name")" = "$size"
  test "$(sha256sum "$dir/$name" | cut -d' ' -f1)" = "$sha256"
  gh attestation verify "$dir/$name" --repo "$repo" --signer-workflow "$SIGNER_WORKFLOW" \
    --source-ref "$SOURCE_REF" --deny-self-hosted-runners > /dev/null
done < "$dir/packages.tsv"
echo "Run $run attempt $attempt built both packages, checked and attested."
