import { test, expect } from "@playwright/test";
import { pageRuntime } from "../packages/engine/pages/build.ts";
import { previewInChrome } from "../packages/engine/src/tools/page-preview.ts";
import { compilePage } from "../packages/engine/src/tools/page.ts";

test("temporary: 120 previews in a row beside Playwright's browser", async ({ page }) => {
  test.setTimeout(900_000);
  await page.goto("data:text/html,<!doctype html><body>");
  const { frame, worker, preview } = await pageRuntime();
  const source = await compilePage(
    {
      html: `<style>body{margin:0}canvas{display:block;width:100%;height:auto}</style><canvas width="1440" height="720"></canvas><div style="height:1100px"></div><script>const c=document.querySelector("canvas").getContext("2d");(function d(){c.fillRect(0,0,720,720);requestAnimationFrame(d)})();</script>`,
    },
    { botId: "example", botsRoot: "" },
  );
  let failed = 0;
  for (let i = 0; i < 120; i++) {
    const t = performance.now();
    try {
      await previewInChrome(
        preview,
        {
          frame,
          worker,
          page: source,
          width: 728,
          offset: i % 2 ? 1200 : 0,
          dark: true,
          check: "",
        },
        new AbortController().signal,
      );
    } catch (error) {
      failed++;
      process.stderr.write(
        `[preview-debug] run ${i} failed after ${Math.round(performance.now() - t)}ms: ${String(error)}\n`,
      );
    }
  }
  process.stderr.write(`[preview-debug] ${failed} of 120 failed\n`);
  expect(failed).toBe(0);
});
