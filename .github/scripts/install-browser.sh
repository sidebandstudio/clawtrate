#!/usr/bin/env bash
# Installs the Chromium that Playwright drives, with the system packages it needs.
#
# The runner's package mirrors sometimes fail in the middle of this (a font package that cannot
# be fetched: "Connection timed out", then "Unable to fetch some archives"), and the job fails
# before a single test has run. So apt retries each fetch and the install is tried twice.
#
# When the mirrors stay down, retrying does not help. The runner's image already carries what
# Chromium needs to start; what the mirrors would add is optional (extra fonts). So the browser
# is then installed alone, and the job goes on only if that browser starts.
set -euo pipefail

echo 'Acquire::Retries "3";' | sudo tee /etc/apt/apt.conf.d/80-retries > /dev/null

for attempt in 1 2; do
  if pnpm exec playwright install --with-deps chromium; then
    exit 0
  fi
  echo "Installing the browser and its system packages failed (attempt $attempt of 2)." >&2
  if [ "$attempt" -lt 2 ]; then
    sleep 30
  fi
done

echo "The package mirrors did not answer. Installing the browser without its system packages." >&2
pnpm exec playwright install chromium

# The whole browser, not the headless shell: it is the one the tests start.
node --input-type=module -e '
import { chromium } from "@playwright/test";
const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage();
await page.setContent("<p>ready</p>");
await browser.close();
'

echo "::warning::The browser was installed without its optional system packages, because the package mirrors did not answer. It starts, so this job goes on."
