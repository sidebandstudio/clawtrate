// A one-time look on a hosted Mac: a released Clawtrate opened from Downloads with macOS's download
// mark, and whether it updates itself there. node e2e-packaged/try-downloads.mjs <downloads|applications> <out>
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "@playwright/test";
if (process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("Only on a hosted Mac.");
const [where, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const downloads = join(homedir(), "Downloads");
const data = join(homedir(), "Library", "Application Support", "Clawtrate");
const started = Date.now(); const lines = [];
const say = (...words) => { const line = `${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s ${words.join(" ")}`; lines.push(line); console.log(line); writeFileSync(join(out, "log.txt"), lines.join("\n")); };
const sh = (file, ...args) => { const ran = spawnSync(file, args, { encoding: "utf8", timeout: 60_000 }); return `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim(); };
const script = (text) => sh("/usr/bin/osascript", "-e", text);
let shots = 0; const shot = (name) => sh("/usr/sbin/screencapture", "-x", join(out, `${String(++shots).padStart(2, "0")}-${name}.png`));
const version = (app) => sh("/usr/libexec/PlistBuddy", "-c", "Print :CFBundleShortVersionString", join(app, "Contents", "Info.plist"));
const mark = (app) => sh("/usr/bin/xattr", "-p", "com.apple.quarantine", app).replace(/[0-9A-F-]{36}/, "<id>");
/** The app's main process: its number and where macOS runs it from. */
const running = () => sh("/bin/ps", "-axo", "pid=,command=").split("\n").map((l) => /^\s*(\d+)\s+(\S.*\/Clawtrate\.app\/Contents\/MacOS\/Clawtrate)(\s|$)/.exec(l)).filter(Boolean).map((m) => ({ pid: Number(m[1]), at: m[2] }))[0];
/** Windows of macOS's own that ask something, in their words; "Open" is pressed only on the first-open question. */
const asks = () => script(`tell application "System Events"
  set said to ""
  repeat with p in (every application process whose name is "CoreServicesUIAgent" or name is "SecurityAgent" or name is "UserNotificationCenter")
    repeat with w in windows of p
      set said to said & (name of p) & ": "
      repeat with e in (entire contents of w)
        try
          if class of e is static text then set said to said & (value of e as text) & " / "
          if class of e is button then set said to said & "[" & (name of e as text) & "] "
        end try
      end repeat
      set said to said & linefeed
    end repeat
  end repeat
  return said
end tell`);
const pressOpen = () => script(`tell application "System Events" to tell process "CoreServicesUIAgent"
  repeat with e in (entire contents of window 1)
    try
      if class of e is button and name of e is "Open" then
        click e
        return "pressed Open"
      end if
    end try
  end repeat
  return "no Open button"
end tell`);
async function open(app, name) {
  rmSync(join(data, "DevToolsActivePort"), { force: true });
  spawn("/usr/bin/open", [app, "--stdout", join(out, `${name}-stdout.txt`), "--stderr", join(out, `${name}-stderr.txt`), "--args", `--user-data-dir=${data}`, "--remote-debugging-port=0"], { stdio: "inherit" });
  let told = "";
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    const text = existsSync(join(data, "DevToolsActivePort")) ? readFileSync(join(data, "DevToolsActivePort"), "utf8") : "";
    if (text.includes("\n")) { const at = running(); say(`${name}: runs from ${at?.at.replace(/[0-9A-F-]{36}/, "<id>")}`); return Number(text.split("\n")[0]); }
    const now = asks();
    if (now && now !== told) { told = now; say(`${name}: macOS asks:`, now); shot(`${name}-macos-asks`); }
    if (/\[Open\]/.test(now) && /downloaded from the internet/i.test(now)) say(`${name}:`, pressOpen());
  }
  shot(`${name}-not-open`); say(`${name}: the app didn't open. Windows: ${asks() || "none"}`); return null;
}
const pageOf = async (port) => { const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); for (let i = 0; i < 60; i++) { const page = browser.contexts()[0]?.pages().find((p) => !p.url().startsWith("devtools:")); if (page) return { browser, page }; await sleep(500); } throw new Error("no window"); };
const get = (page) => page.evaluate(() => window.clawtrateHost.desktopUpdates.get());
const brief = (s) => JSON.stringify({ running: s.runningVersion, state: s.state, install: s.install, byItself: s.installsByItself, inspection: s.inspectionFailure, attempt: s.lastAttempt ?? s.attempt });
/** Everything a person reads: the update panel, and Settings › Updates. */
async function read(page, name) {
  await page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-${name}.png`) });
  const words = await page.evaluate(() => [...document.querySelectorAll(".update-panel, [data-testid*=update], .settings-pane")].map((e) => e.innerText.replace(/\s+/g, " ").trim()).filter(Boolean).join(" || "));
  say(`${name}: on screen:`, words.slice(0, 900) || "(nothing of an update)");
}
/** Follows the update as a person would: waits for it, presses Download and Restart. */
async function update(port, name, app) {
  const { browser, page } = await pageOf(port);
  await page.waitForFunction(() => typeof window.clawtrateHost?.desktopUpdates?.get === "function", null, { timeout: 60_000 });
  let s; for (let i = 0; i < 60; i++) { s = await get(page).catch(() => null); if (s) break; await sleep(1000); }
  say(`${name}: first`, brief(s)); await sleep(20_000); s = await get(page); say(`${name}: after 20 s`, brief(s)); await read(page, `${name}-opened`);
  if (["not-checked", "failed", "nothing-newer"].includes(s.state.kind)) { await page.evaluate((x) => window.clawtrateHost.desktopUpdates.check(x.selectedTrack, x.revision), s); await sleep(8000); s = await get(page); say(`${name}: after a check`, brief(s)); }
  await page.keyboard.press("Meta+Comma"); await sleep(1500); await page.getByText("Updates", { exact: true }).first().click({ timeout: 5000 }).catch((e) => say("no Updates row:", String(e).slice(0, 120))); await sleep(1500); await read(page, `${name}-settings`);
  const press = async (label) => { const b = page.getByRole("button", { name: label, exact: true }).last(); if (await b.count()) { await b.click({ timeout: 5000 }).then(() => say(`${name}: pressed ${label}`), (e) => say(`${name}: couldn't press ${label}:`, String(e).slice(0, 160))); return true; } say(`${name}: no button ${label}`); return false; };
  if (s.state.kind === "offered" && !(await press("Download"))) await page.evaluate((id) => window.clawtrateHost.desktopUpdates.download(id), s.state.offerId);
  let last = ""; for (let i = 0; i < 150; i++) { s = await get(page).catch(() => null); if (!s) break; if (s.state.kind !== last) { last = s.state.kind; say(`${name}:`, brief(s)); } if (!["downloading", "offered"].includes(s.state.kind)) break; await sleep(2000); }
  await sleep(1000); await read(page, `${name}-downloaded`);
  if (s?.install?.kind === "restart-available") {
    const before = running(); if (!(await press("Restart to Update"))) await page.evaluate((id) => { void window.clawtrateHost.desktopUpdates.restart(id); }, s.install.offerId).catch(() => {});
    await sleep(1500); const sheet = page.getByRole("dialog").getByRole("button", { name: /^Restart/ }); if (await sheet.count().catch(() => 0)) await sheet.first().click().catch(() => {});
    let told = ""; for (let i = 0; i < 90; i++) { await sleep(2000); const now = running(); const q = asks(); if (q && q !== told) { told = q; say(`${name}: macOS asks:`, q); shot(`${name}-macos-asks`); } if (i % 5 === 0) { const st = await get(page).catch(() => null); say(`${name}: ${now ? `runs (${now.pid === before?.pid ? "the same process" : "a new process"})` : "not running"}, the file says ${version(app)}${st ? `, ${brief(st).slice(0, 260)}` : ""}`); if (st && ["handoff-failed", "handoff-unconfirmed", "handed-to-system"].includes(st.state.kind) && i > 30) { await read(page, `${name}-after-restart`); break; } } if (now && now.pid !== before?.pid && i > 4) break; }
  }
  await browser.close().catch(() => {});
}
const quit = async () => { script('tell application "Clawtrate" to quit'); for (let i = 0; i < 20 && running(); i++) await sleep(1000); const p = running(); if (p) spawnSync("/bin/kill", [String(p.pid)]); await sleep(2000); };
const bots = (page) => page.evaluate(async () => (await window.clawtrateHost.hello()).state.bots?.map((b) => b.name).join(", ")).catch((e) => String(e).slice(0, 120));
const kept = async (name) => { const port = await open(app, name); if (!port) return; const { browser, page } = await pageOf(port); await sleep(12_000); const s = await get(page); say(`${name}: runs ${s.runningVersion},`, brief(s)); await read(page, `${name}-window`); const seen = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme ?? null, text: document.body.innerText.replace(/\s+/g, " ").slice(0, 400) })); say(`${name}: bots:`, await bots(page), "| window says", JSON.stringify(seen)); await browser.close().catch(() => {}); };

// As Safari leaves it: the zip carries the mark, and Archive Utility gives it to the app.
let app = join(downloads, "Clawtrate.app"); const zip = readdirSync(downloads).find((n) => /^Clawtrate-.*\.zip$/.test(n));
sh("/usr/bin/xattr", "-w", "com.apple.quarantine", `0083;${Math.floor(Date.now() / 1000).toString(16)};Safari;${crypto.randomUUID().toUpperCase()}`, join(downloads, zip));
sh("/usr/bin/open", join(downloads, zip)); for (let i = 0; i < 60 && !existsSync(join(app, "Contents", "MacOS", "Clawtrate")); i++) await sleep(1000); await sleep(3000);
if (!existsSync(app)) { say("Archive Utility didn't unpack it; ditto and the mark by hand"); sh("/usr/bin/ditto", "-x", "-k", join(downloads, zip), downloads); sh("/usr/bin/xattr", "-w", "-r", "com.apple.quarantine", mark(join(downloads, zip)), app); }
say(sh("/usr/bin/sw_vers", "-productVersion"), "version", version(app), "mark", mark(app));
const move = () => { say("Finder moves it:", script(`tell application "Finder" to move (POSIX file "${join(downloads, "Clawtrate.app")}" as alias) to folder "Applications" of startup disk`).slice(0, 200)); app = "/Applications/Clawtrate.app"; say("in Applications:", existsSync(app), "mark", mark(app)); };
if (where === "applications") move();
const port = await open(app, "first");
if (port) {
  const { browser, page } = await pageOf(port); await sleep(8000);
  const made = await page.evaluate(async () => {
    const host = window.clawtrateHost; const c = (await host.hello()).state.connection;
    try { return JSON.stringify(await host.send({ type: "createBot", name: "Juniper", avatar: null, account: null, provider: "codex", model: "gpt-5", effort: null, job: "Keeps the garden.", stamp: { gatewayId: c.gatewayId, target: c.target } })); } catch (e) { return String(e); }
  }).catch((e) => String(e)); await sleep(3000); say("a bot:", made.slice(0, 300), "| bots:", await bots(page));
  await browser.close().catch(() => {});
  await update(port, "first", app);
}
shot("end"); say("the file says", version(app), "| runs:", JSON.stringify(running())?.replace(/[0-9A-F-]{36}/, "<id>"));
await quit(); await kept("again"); await quit();
if (where === "downloads") { move(); const p = await open(app, "moved"); if (p) await update(p, "moved", app); await sleep(5000); await quit(); await kept("moved-again"); await quit(); }
say("the end: the file says", version(app)); process.exit(0);
