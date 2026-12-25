// A one-time look on a GitHub machine: which caught errors the script throws while it starts.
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

// ---- where each byte of the built script comes from ----------------------------------------
const assets = path.join(out, "assets");
const name = fs.readdirSync(assets).find((each) => /^index-.*\.js$/.test(each));
const js = fs.readFileSync(path.join(assets, name), "utf8");
const map = JSON.parse(fs.readFileSync(path.join(assets, `${name}.map`), "utf8"));
const digit = Object.fromEntries([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].map((c, i) => [c, i]));
/** Starts of segments in the script, as offsets, each with its source's number. */
const starts = [];
{
  let offset = 0;
  let source = 0;
  const lines = js.split("\n");
  map.mappings.split(";").forEach((line, row) => {
    let column = 0;
    for (const segment of line.split(",")) {
      if (!segment) continue;
      const fields = [];
      let value = 0;
      let shift = 0;
      for (const c of segment) {
        const d = digit[c];
        value |= (d & 31) << shift;
        if (d & 32) shift += 5;
        else {
          fields.push(value & 1 ? -(value >> 1) : value >> 1);
          value = 0;
          shift = 0;
        }
      }
      column += fields[0];
      if (fields.length > 1) source += fields[1];
      starts.push([offset + column, fields.length > 1 ? source : -1]);
    }
    offset += (lines[row]?.length ?? 0) + 1;
  });
}
const sourceAt = (offset) => {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle][0] <= offset) low = middle;
    else high = middle - 1;
  }
  return map.sources[starts[low]?.[1]] ?? "?";
};

// ---- which caught errors the script throws while it starts --------------------------------------
const line = [0];
for (let i = js.indexOf("\n"); i >= 0; i = js.indexOf("\n", i + 1)) line.push(i + 1);
const browser = await chromium.launch();
for (const [what, query] of Object.entries(PAGES)) {
  const context = await browser.newContext(size);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Debugger.enable");
  await cdp.send("Debugger.setPauseOnExceptions", { state: "all" });
  const seen = [];
  cdp.on("Debugger.paused", async ({ reason, data, callFrames }) => {
    seen.push(`${reason}: ${String(data?.description ?? data?.value).split("\n")[0].slice(0, 160)}\n      ${callFrames.slice(0, 5).map((f) => {
      const { lineNumber, columnNumber } = f.location;
      const from = f.url.endsWith(name) ? sourceAt(line[lineNumber] + columnNumber).replace(/^(\.\.\/)+/, "") : f.url.split("/").pop();
      const at = f.url.endsWith(name) ? line[lineNumber] + columnNumber : 0;
      return `${f.functionName || "(top)"} in ${from}${at ? ` … ${js.slice(Math.max(0, at - 90), at + 60).replace(/\s+/g, " ")} …` : ""}`;
    }).join("\n      < ")}`);
    await cdp.send("Debugger.resume").catch(() => {});
  });
  await page.clock.setFixedTime(NOW);
  await page.goto(at(query));
  await page.locator(".app").waitFor();
  console.log(`${what}: ${seen.length} errors thrown while it loads`);
  for (const each of seen.slice(0, 12)) console.log("  ", each);
  await context.close();
}
await browser.close();
server.close();
