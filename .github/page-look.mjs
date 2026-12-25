// A one-time look on a GitHub machine: which call makes the browser read the script twice.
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


// ---- which call of the browser's own takes the long moment ------------------------------------------
const browser = await chromium.launch();
/** Wraps what a page can call, and keeps each call that took long, with its name. */
const wrap = () => {
  const long = (globalThis.__long = []);
  let depth = 0;
  const timed = (name, own) =>
    new Proxy(own, {
      apply(target, self, given) {
        const from = performance.now();
        depth += 1;
        try {
          return Reflect.apply(target, self, given);
        } finally {
          depth -= 1;
          const ms = performance.now() - from;
          if (ms > 12) long.push(`${ms.toFixed(0)} ms ${name}(${given.map((g) => (typeof g === "string" ? g.slice(0, 60) : typeof g)).join(", ")}) at ${from.toFixed(0)}, inside ${depth}`);
        }
      },
      construct(target, given, as) {
        const from = performance.now();
        const made = Reflect.construct(target, given, as);
        const ms = performance.now() - from;
        if (ms > 12) long.push(`${ms.toFixed(0)} ms new ${name}(${given.map((g) => String(g).slice(0, 60)).join(", ")}) at ${from.toFixed(0)}`);
        return made;
      },
    });
  for (const [what, of] of Object.entries({ window, Document: Document.prototype, Element: Element.prototype, Node: Node.prototype, HTMLElement: HTMLElement.prototype, EventTarget: EventTarget.prototype, Storage: Storage.prototype, History: History.prototype, Navigator: Navigator.prototype, CSS, Intl, Object, Reflect, JSON, Math, Array: Array.prototype, String: String.prototype, Date: Date.prototype, RegExp: RegExp.prototype, Function: Function.prototype, MutationObserver: MutationObserver.prototype, Canvas: HTMLCanvasElement.prototype, Context: CanvasRenderingContext2D.prototype, URLStatic: URL, Performance: Performance.prototype, FontFaceSet: globalThis.FontFaceSet?.prototype ?? {} })) {
    for (const key of Object.getOwnPropertyNames(of)) {
      if (["constructor", "apply", "call", "bind", "toString", "performance", "Object", "Function", "Proxy", "Reflect", "Array", "Promise", "Symbol", "Error"].includes(key)) continue;
      const found = Object.getOwnPropertyDescriptor(of, key);
      if (!found?.configurable && !found?.writable) continue;
      try {
        if (typeof found.value === "function") Object.defineProperty(of, key, { ...found, value: timed(`${what}.${key}`, found.value) });
        else if (found.get && found.configurable && what !== "window") Object.defineProperty(of, key, { ...found, get: timed(`${what}.${key} (read)`, found.get), ...(found.set && { set: timed(`${what}.${key} (set)`, found.set) }) });
      } catch {}
    }
  }
};
for (const [what, query] of Object.entries(PAGES)) {
  const context = await browser.newContext(size);
  const page = await context.newPage();
  await page.addInitScript(wrap);
  await page.goto(at(query));
  await page.locator(".app").waitFor({ timeout: 15_000 }).catch((e) => console.log(String(e).slice(0, 200)));
  const long = await page.evaluate(() => globalThis.__long);
  console.log(`${what}: ${long.length} long calls`);
  for (const each of long.slice(0, 25)) console.log("  ", each);
  await context.close();
}
// The browser's own record: what stood around the second reading, with every category that names a stack.
{
  const context = await browser.newContext(size);
  const page = await context.newPage();
  await browser.startTracing(page, { categories: ["*", "disabled-by-default-v8.compile", "disabled-by-default-v8.stack_trace", "disabled-by-default-v8.runtime", "disabled-by-default-v8.runtime_stats", "disabled-by-default-devtools.timeline", "disabled-by-default-blink.debug"] });
  await page.goto(at(PAGES.main));
  await page.locator(".app").waitFor();
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString());
  const twice = traceEvents.filter((e) => e.ph === "X" && e.name === "V8.CollectSourcePositions").sort((a, b) => b.dur - a.dur).slice(0, 2);
  for (const each of twice) {
    const near = traceEvents.filter((o) => o.tid === each.tid && o.pid === each.pid && o !== each && o.ts <= each.ts + each.dur + 400 && o.ts + (o.dur ?? 0) >= each.ts - 400 && !/ParseProgram|PreParse|RunTask|V8.ParseFunction|V8.CompileIgnition/.test(o.name)).sort((a, b) => a.ts - b.ts);
    console.log(`second reading of ${(each.dur / 1000).toFixed(0)} ms, on ${each.args ? JSON.stringify(each.args).slice(0, 200) : ""}; around it:`);
    for (const o of near.slice(0, 30)) console.log(`   ${((o.ts - each.ts) / 1000).toFixed(2)} ms ${o.ph} ${o.name} [${o.cat}] ${((o.dur ?? 0) / 1000).toFixed(2)} ms ${JSON.stringify(o.args ?? {}).slice(0, 260)}`);
  }
  await context.close();
}
await browser.close();
server.close();
