// A one-time look on a GitHub machine: who makes the browser read the script twice, and what a setting saves.
// node .github/page-look.mjs <built page>
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const [out] = process.argv.slice(2);
const { chromium } = createRequire(`${process.cwd()}/package.json`)("@playwright/test");
const type = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html", ".woff2": "font/woff2", ".png": "image/png", ".webp": "image/webp" };
const server = http.createServer((request, response) => {
  const file = path.join(out, new URL(request.url, "http://x").pathname.replace(/\/$/, "/index.html"));
  if (!file.startsWith(out) || !fs.existsSync(file)) return response.writeHead(404).end();
  response.writeHead(200, { "content-type": type[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(response);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const at = (query) => `http://127.0.0.1:${server.address().port}/?${query}&theme=dark`;
const PAGES = {
  main: "scene=main&bot=otto&task=agent:otto:disk-space",
  card: "commands=show&scene=approval-pending",
};
const NOW = new Date("2026-06-10T12:00:00-04:00");
const size = { viewport: { width: 1440, height: 900 }, colorScheme: "dark" };
const median = (all) => [...all].sort((a, b) => a - b)[all.length >> 1];
async function load(browser, query, { fixed = true, before } = {}) {
  const context = await browser.newContext(size);
  const page = await context.newPage();
  await before?.(page);
  if (fixed) await page.clock.setFixedTime(NOW);
  const from = performance.now();
  await page.goto(at(query));
  const loaded = performance.now();
  await page.locator(".app").waitFor();
  await page.waitForFunction((seen) => ++seen.runs > 2, { runs: 0 }, { polling: "raf" });
  const ready = performance.now();
  return { context, page, goto: loaded - from, ready: ready - from };
}

// ---- 1. whose error traces are written while the page loads --------------------------------
{
  const browser = await chromium.launch();
  const { page, context } = await load(browser, PAGES.main, {
    before: (page) =>
      page.addInitScript(() => {
        const seen = (globalThis.__traces = []);
        Error.prepareStackTrace = (error, frames) => {
          const places = frames.slice(0, 6).map((f) => `${f.getFunctionName() ?? "?"}@${(f.getFileName() ?? "?").split("/").pop()}:${f.getLineNumber()}:${f.getColumnNumber()}`);
          seen.push(`${error?.name}: ${String(error?.message).slice(0, 80)} | ${places.join(" < ")}`);
          return `${error}\n${frames.map((f) => `    at ${f}`).join("\n")}`;
        };
      }),
  });
  const traces = await page.evaluate(() => globalThis.__traces);
  console.log(`error traces written by the page itself while it loads: ${traces.length}`);
  for (const each of traces.slice(0, 12)) console.log("  ", each.slice(0, 420));
  await context.close();
  const said = [];
  const watched = await load(browser, PAGES.main, { before: (page) => page.on("console", (m) => said.push(`${m.type()}: ${m.text().slice(0, 120)} @${m.location().lineNumber}`)) });
  console.log(`console lines while it loads: ${said.length}`, said.slice(0, 6).join(" | "));
  await watched.context.close();
  await browser.close();
}

// ---- 2. where in the load the second reading is --------------------------------------------
for (const fixed of [true, false]) {
  const browser = await chromium.launch();
  const context = await browser.newContext(size);
  const page = await context.newPage();
  if (fixed) await page.clock.setFixedTime(NOW);
  await browser.startTracing(page, { categories: ["-*", "devtools.timeline", "v8", "disabled-by-default-v8.compile", "loading"] });
  await page.goto(at(PAGES.main));
  await page.locator(".app").waitFor();
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString());
  const all = traceEvents.filter((each) => each.ph === "X");
  const start = Math.min(...all.filter((each) => each.name === "v8.evaluateModule").map((each) => each.ts));
  const twice = all.filter((each) => each.name === "V8.CollectSourcePositions" && each.dur > 3000);
  console.log(`\nwith the test's clock ${fixed}: read again ${twice.length} times, ${(twice.reduce((sum, each) => sum + each.dur, 0) / 1000).toFixed(0)} ms`);
  for (const each of twice.slice(0, 6)) {
    const around = all.filter((o) => o.tid === each.tid && o.ts <= each.ts && o.ts + (o.dur ?? 0) >= each.ts + each.dur && o !== each).sort((a, b) => a.dur - b.dur);
    console.log(`   ${((each.ts - start) / 1000).toFixed(0)} ms after the script begins, ${(each.dur / 1000).toFixed(0)} ms, inside: ${around.slice(0, 6).map((o) => `${o.name}${o.args?.data?.functionName ? ` ${o.args.data.functionName}` : ""}${o.args?.data?.url ? ` ${String(o.args.data.url).split("/").pop().slice(0, 24)}:${o.args.data.lineNumber ?? ""}:${o.args.data.columnNumber ?? ""}` : ""}`).join(" < ")}`);
  }
  await context.close();
  await browser.close();
}

// ---- 3. what a setting saves: alone, and with four browsers at once as in a test run ---------
const SETTINGS = {
  "as now": [],
  "line numbers at once": ["--js-flags=--no-enable-lazy-source-positions"],
};
for (const together of [1, 4]) {
  const results = {};
  // Turn by turn, so a slow minute of the machine meets both.
  for (let turn = 0; turn < 4; turn++) {
    for (const [what, args] of Object.entries(SETTINGS)) {
      const browsers = await Promise.all(Array.from({ length: together }, () => chromium.launch({ args })));
      await Promise.all(
        browsers.map(async (browser) => {
          for (let i = 0; i < 6; i++) {
            for (const [page, query] of Object.entries(PAGES)) {
              const each = await load(browser, query);
              if (i) (results[`${page}, ${what}`] ??= []).push(each);
              await each.context.close();
            }
          }
        }),
      );
      await Promise.all(browsers.map((browser) => browser.close()));
    }
  }
  console.log(`\n${together} at once:`);
  for (const [what, all] of Object.entries(results).sort()) console.log(`  ${what.padEnd(32)} goto ${median(all.map((e) => e.goto)).toFixed(0).padStart(5)} ms   ready ${median(all.map((e) => e.ready)).toFixed(0).padStart(5)} ms   (${all.length} loads)`);
}
server.close();
