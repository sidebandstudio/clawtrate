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

echo "Installing the browser with its system packages failed twice. Installing the browser alone." >&2
pnpm exec playwright install chromium

# Both programs the tests start: the headless shell (Playwright's default) and the whole browser.
node --input-type=module -e '
import { chromium } from "@playwright/test";
for (const options of [{}, { channel: "chromium" }]) {
  const browser = await chromium.launch(options);
  const page = await browser.newPage();
  await page.setContent("<p>ready</p>");
  await browser.close();
}
'

echo "::warning::Installing the browser with its system packages failed, so it was installed without them. Both the headless shell and the whole browser start, so this job goes on."
