#!/usr/bin/env bash
# Installs the Chromium that Playwright drives, with the system packages it needs.
#
# The runner's package mirrors sometimes fail in the middle of this (a font package that cannot
# be fetched: "Connection timed out", then "Unable to fetch some archives"), and the job fails
# before a single test has run. Left alone, apt then waits on each dead mirror for minutes, which
# a job with a short time limit does not have.
#
# So the install with system packages gets one bounded try. The runner's image already carries
# what Chromium needs to start; what the mirrors would add is optional (extra fonts). If the try
# fails or runs out of time, the browser is installed alone, and the job goes on only if both
# programs the tests start do start.
set -euo pipefail

# apt gives up on a mirror that does not answer within 15 seconds, and retries a fetch once.
printf '%s\n' \
  'Acquire::Retries "1";' \
  'Acquire::http::Timeout "15";' \
  'Acquire::https::Timeout "15";' \
  | sudo tee /etc/apt/apt.conf.d/80-ci-fetch > /dev/null

# A working install takes about a minute.
if timeout --kill-after=10 150 pnpm exec playwright install --with-deps chromium; then
  exit 0
fi

echo "Installing the browser with its system packages failed or took too long. Installing the browser alone." >&2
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
