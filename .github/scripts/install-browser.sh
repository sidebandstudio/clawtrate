#!/usr/bin/env bash
# Playwright uses the headless shell in both suites. Private previews launch
# the runner's system Chrome separately.
set -euo pipefail

if [[ ${1:-} != true ]]; then
  pnpm exec playwright install --only-shell chromium
fi

# A cache hit supplies the executable. Its shared libraries come from the runner image.
browser=$(find "$HOME/.cache/ms-playwright" -type f -name chrome-headless-shell -print -quit)
if [[ -z "$browser" ]]; then
  echo "Playwright's headless shell is missing." >&2
  exit 1
fi
libraries=$(ldd "$browser")
if [[ "$libraries" != *"=> not found"* ]]; then
  exit 0
fi

# A slow package mirror can hold the job for minutes. Install only when a library
# is missing and check the browser itself if apt failed on an optional package.
printf '%s\n' \
  'Acquire::Retries "1";' \
  'Acquire::http::Timeout "15";' \
  'Acquire::https::Timeout "15";' \
  | sudo tee /etc/apt/apt.conf.d/80-ci-fetch > /dev/null

if ! timeout --kill-after=10 150 pnpm exec playwright install-deps chromium; then
  echo "::warning::The system package install failed or timed out. Checking the headless shell."
fi

node --input-type=module -e '
import { chromium } from "@playwright/test";
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent("<p>ready</p>");
} finally {
  await browser.close();
}
'
