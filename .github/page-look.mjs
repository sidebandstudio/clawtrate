// A one-time look on a GitHub machine: what one load of the screen tests' page is made of.
// node .github/page-look.mjs <built page> [loads]
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const [out, loads = "20"] = process.argv.slice(2);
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
const MAIN = "scene=main&bot=otto&task=agent:otto:disk-space";
const CARD = "commands=show&scene=approval-pending";
const NOW = new Date("2026-06-10T12:00:00-04:00");
const size = { viewport: { width: 1440, height: 900 }, colorScheme: "dark" };
const median = (all) => [...all].sort((a, b) => a - b)[all.length >> 1];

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
const group = (source) => {
  const npm = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/.exec(source);
  if (npm) return /^(react|react-dom|scheduler)$/.test(npm[1]) ? "React" : "other npm";
  const ui = /packages\/ui\/src\/([^/]+)\//.exec(source);
  if (ui) return `ui/${ui[1]}`;
  if (/packages\/ui\/src\//.test(source)) return "ui (top)";
  if (/packages\/ui\/test\//.test(source)) return "test files";
  if (/src\/fixture\//.test(source)) return "the tests' data";
  return /packages\/([^/]+)\//.exec(source)?.[1] ?? "other";
};
const bytes = {};
starts.forEach(([offset], i) => {
  const of = group(sourceAt(offset));
  bytes[of] = (bytes[of] ?? 0) + (starts[i + 1]?.[0] ?? js.length) - offset;
});

const browser = await chromium.launch();
/** One load as a test does it. */
async function load(context, query, before) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await before?.(cdp);
  await page.clock.setFixedTime(NOW);
  const from = performance.now();
  await page.goto(at(query));
  const loaded = performance.now();
  await page.locator(".app").waitFor();
  await page.waitForFunction((seen) => ++seen.runs > 2, { runs: 0 }, { polling: "raf" });
  return { page, cdp, goto: loaded - from, ready: performance.now() - from };
}

// ---- 1. the time, in a context of its own each time, and again in the same one --------------
for (const [what, query] of [["main", MAIN], ["a card", CARD]]) {
  const own = [];
  for (let i = 0; i < +loads; i++) {
    const context = await browser.newContext(size);
    own.push(await load(context, query));
    await context.close();
  }
  const context = await browser.newContext(size);
  const same = [];
  for (let i = 0; i < +loads; i++) {
    const each = await load(context, query);
    if (i > 2) same.push(each);
    await each.page.close();
  }
  await context.close();
  const m = (all, key) => median(all.map((each) => each[key])).toFixed(0);
  console.log(`${what}: a context of its own: goto ${m(own, "goto")} ms, ready ${m(own, "ready")} | the same context again: goto ${m(same, "goto")}, ready ${m(same, "ready")}`);
}

// ---- 2. what the browser does in it -----------------------------------------------------------
{
  const sums = [];
  for (let i = 0; i < 6; i++) {
    const context = await browser.newContext(size);
    const page = await context.newPage();
    await page.clock.setFixedTime(NOW);
    await browser.startTracing(page, { categories: ["-*", "devtools.timeline", "v8", "disabled-by-default-v8.compile", "blink.user_timing", "loading"] });
    await page.goto(at(MAIN));
    await page.locator(".app").waitFor();
    const { traceEvents } = JSON.parse((await browser.stopTracing()).toString());
    const sum = {};
    for (const each of traceEvents) if (each.ph === "X" && each.dur) sum[each.name] = (sum[each.name] ?? 0) + each.dur / 1000;
    sums.push(sum);
    await context.close();
  }
  const names = new Set(sums.flatMap((each) => Object.keys(each)));
  const rows = [...names].map((each) => [median(sums.map((sum) => sum[each] ?? 0)), each]).sort((a, b) => b[0] - a[0]);
  console.log("\nwhat the browser does in one load of main (ms, outer ones contain inner ones):");
  for (const [ms, each] of rows.slice(0, 26)) console.log(`${ms.toFixed(1).padStart(8)}  ${each}`);
}

// ---- 3. whose code runs, and how much of the script runs at all --------------------------------
for (const [what, query] of [["main", MAIN], ["a card", CARD]]) {
  const context = await browser.newContext(size);
  const { cdp } = await load(context, query, async (cdp) => {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.startPreciseCoverage", { callCount: false, detailed: false });
  });
  const { result } = await cdp.send("Profiler.takePreciseCoverage");
  const script = result.find((each) => each.url.endsWith(name));
  const used = {};
  let all = 0;
  // Innermost function wins: mark the bytes outer to inner.
  const marks = new Uint8Array(js.length);
  for (const each of script.functions) for (const range of each.ranges) marks.fill(range.count ? 1 : 0, range.startOffset, range.endOffset);
  starts.forEach(([offset], i) => {
    const end = starts[i + 1]?.[0] ?? js.length;
    let ran = 0;
    for (let at = offset; at < end; at++) ran += marks[at];
    all += ran;
    const of = group(sourceAt(offset));
    used[of] = (used[of] ?? 0) + ran;
  });
  console.log(`\n${what}: ${(all / 1024).toFixed(0)} of ${(js.length / 1024).toFixed(0)} KB of the script run`);
  for (const [of, size] of Object.entries(bytes).sort((a, b) => b[1] - a[1]).slice(0, 24)) console.log(`${(size / 1024).toFixed(0).padStart(6)} KB, ${((100 * (used[of] ?? 0)) / size).toFixed(0).padStart(3)} % run  ${of}`);
  await context.close();
}
{
  const time = {};
  let total = 0;
  for (let i = 0; i < 6; i++) {
    const context = await browser.newContext(size);
    const { cdp } = await load(context, MAIN, async (cdp) => {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
      await cdp.send("Profiler.start");
    });
    const { profile } = await cdp.send("Profiler.stop");
    const node = new Map(profile.nodes.map((each) => [each.id, each]));
    const line = [0];
    for (let at = js.indexOf("\n"); at >= 0; at = js.indexOf("\n", at + 1)) line.push(at + 1);
    profile.samples.forEach((id, n) => {
      const { callFrame } = node.get(id);
      const ms = profile.timeDeltas[n] / 1000;
      if (callFrame.functionName === "(idle)") return;
      const of = callFrame.url.endsWith(name) ? group(sourceAt(line[callFrame.lineNumber] + callFrame.columnNumber)) : callFrame.functionName || "(none)";
      time[of] = (time[of] ?? 0) + ms / 6;
      total += ms / 6;
    });
    await context.close();
  }
  console.log(`\nwhere the processor is in one load of main, ${total.toFixed(0)} ms in all:`);
  for (const [of, ms] of Object.entries(time).sort((a, b) => b[1] - a[1]).slice(0, 22)) console.log(`${ms.toFixed(1).padStart(8)}  ${of}`);
}
await browser.close();
server.close();
