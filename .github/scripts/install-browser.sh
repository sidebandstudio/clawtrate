#!/usr/bin/env bash
# Installs the Chromium that Playwright drives, with the system packages it needs.
#
# The runner's package mirrors sometimes fail in the middle of this (a font package that cannot
# be fetched: "Connection timed out", then "Unable to fetch some archives"), and the job fails
# before a single test has run. So apt retries each fetch, and the whole install is tried three
# times with a pause between tries.
set -euo pipefail

echo 'Acquire::Retries "5";' | sudo tee /etc/apt/apt.conf.d/80-retries > /dev/null

for attempt in 1 2 3; do
  if pnpm exec playwright install --with-deps chromium; then
    exit 0
  fi
  echo "Installing the browser and its packages failed (attempt $attempt of 3)." >&2
  if [ "$attempt" -lt 3 ]; then
    sleep $((attempt * 30))
  fi
done

exit 1
