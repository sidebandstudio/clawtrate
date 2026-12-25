// A one-time look on a hosted Mac: Clawtrate opened from Downloads offers to move to Applications.
// node e2e-packaged/try-move.mjs <folder with the three zips> <out> [step,step…]
// Opened plainly, as a person does; its dialogs are read and pressed through System Events.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "@playwright/test";
if (process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("Only on a hosted Mac.");

const [zips, out, only = ""] = process.argv.slice(2);
mkdirSync(join(out, "screens"), { recursive: true });
const HOME = homedir();
const DOWN = join(HOME, "Downloads", "Clawtrate.app");
const APPS = "/Applications/Clawtrate.app";
const DATA = join(HOME, "Library", "Application Support", "Clawtrate");
const KEPT = join(tmpdir(), "data-with-a-bot");
const TRASH = join(HOME, ".Trash");
const HERE = import.meta.dirname;
const RELEASED = "0.2.244";
const started = Date.now();
const lines = [];
const plain = (text) => String(text).replace(/[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}/g, "<id>");
const say = (...words) => {
  const line = `${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s ${plain(words.join(" "))}`;
  lines.push(line);
  console.log(line);
  writeFileSync(join(out, "log.txt"), lines.join("\n"));
};
const ran = (file, args, options = {}) => {
  const done = spawnSync(file, args, { encoding: "utf8", timeout: 90_000, ...options });
  return { ok: done.status === 0, text: `${done.stdout ?? ""}${done.stderr ?? ""}`.trim() };
};
const sh = (file, ...args) => ran(file, args).text;
let shots = 0;
const shot = (name) => {
  const file = `${String(++shots).padStart(2, "0")}-${name}.png`;
  sh("/usr/sbin/screencapture", "-x", join(out, file));
  return file;
};

// ---- the app from outside -------------------------------------------------------------------
/** The app's main processes, each with where macOS runs it from. */
const mains = () =>
  execFileSync("/bin/ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 1 << 25 })
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\S.*\/Clawtrate\.app)\/Contents\/MacOS\/Clawtrate(?:\s|$)/.exec(l))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), at: m[2] }));
const windows = () => {
  const said = ran("/usr/bin/osascript", ["-l", "JavaScript", join(HERE, "first-run", "window-server.js")]);
  try {
    return JSON.parse(said.text);
  } catch {
    return [];
  }
};
const helper = (pid, ...args) =>
  ran("/usr/bin/osascript", [join(HERE, "background-update", "window.applescript"), String(pid), ...args]);
/** Words and buttons of the app's windows and dialogs, a line each. */
const read = (pid) => {
  const said = helper(pid, "read");
  return said.ok ? said.text : "";
};
const words = (text) =>
  text
    .split("\n")
    .map((l) => l.split("\t"))
    .filter(([role, , label]) => label && /StaticText|Button|Heading|Link|CheckBox/.test(role))
    .map(([role, , label]) => (/Button/.test(role) ? `[${label}]` : label));
let reads = 0;
const keep = (name, text) =>
  writeFileSync(join(out, "screens", `${String(++reads).padStart(2, "0")}-${name}.txt`), plain(text));

/** Windows on the screen that belong to neither the app nor the desktop: macOS asking something. */
const QUIET =
  /^(Clawtrate|Window Server|Dock|Finder|Control ?Cent(er|re)|SystemUIServer|Spotlight|Terminal|WindowManager|TextInputMenuAgent|Notification Cent(er|re)|loginwindow|screencapture|Archive Utility|Wallpaper|Open and Save Panel Service.*)$/;
const strangers = () =>
  windows()
    .filter((w) => !QUIET.test(w.owner ?? "") && (w.bounds?.Height ?? 0) > 60 && (w.layer ?? 0) >= 0)
    .map((w) => `${w.owner} "${w.title ?? ""}" ${w.bounds.Width}x${w.bounds.Height}`);
const known = new Set();
/** Says and pictures anything new macOS shows. True when there was something. */
function macAsks(where) {
  const now = strangers().filter((each) => !known.has(each));
  if (!now.length) return false;
  now.forEach((each) => known.add(each));
  say(`!! ${where}: a window of macOS's own:`, now.join(" | "), "→", shot(`${where}-macos-shows`));
  return true;
}

const PLAIN_ENV = () => {
  const { username, homedir: home, shell } = userInfo();
  return {
    HOME: home,
    USER: username,
    LOGNAME: username,
    SHELL: shell ?? "/bin/zsh",
    TMPDIR: tmpdir(),
    LANG: "en_US.UTF-8",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  };
};
/** Opens the app as a person does. Gives its new main process, or the one that was there already. */
async function open(app, name, { tree = true } = {}) {
  const before = mains().map((m) => m.pid);
  const args = tree ? ["--args", "--force-renderer-accessibility"] : [];
  const said = ran("/usr/bin/open", [app, ...args], { env: PLAIN_ENV() });
  if (!said.ok) say(`${name}: open says`, said.text);
  for (let i = 0; i < 60; i++) {
    const now = mains();
    const fresh = now.find((m) => !before.includes(m.pid));
    if (fresh) {
      say(`${name}: runs from`, fresh.at);
      return fresh.pid;
    }
    if (before.length && i > 12 && now.length) return now[0].pid;
    if (i % 4 === 3) macAsks(name);
    await sleep(500);
  }
  say(`${name}: it didn't start`, shot(`${name}-not-started`));
  throw new Error(`${name}: it didn't start`);
}
/** Waits for words in the app's windows; null when they don't come. */
async function until(pid, wanted, seconds, name) {
  const end = Date.now() + seconds * 1000;
  let text = "";
  while (Date.now() < end) {
    text = read(pid);
    if (typeof wanted === "string" ? text.includes(wanted) : wanted.test(text)) return text;
    if (!mains().some((m) => m.pid === pid)) return null;
    await sleep(400);
  }
  keep(`${name}-not-found`, text);
  say(`${name}: "${wanted}" didn't come in ${seconds} s. On screen:`, words(text).slice(0, 14).join(" / "));
  shot(`${name}-not-found`);
  return null;
}
const press = (pid, label, how = "is") => helper(pid, "press", label, how).text === "ok";
/** What a dialog says: its words and its buttons, without the page behind it. */
const dialog = (text) => {
  const sheet = text.search(/^AXSheet/m);
  const from = sheet < 0 ? text : text.slice(sheet);
  const own = words(from.split(/\nAXWebArea/)[0]).slice(0, 10).join(" / ");
  return own || `(in the page) ${words(text).slice(0, 8).join(" / ")}`;
};
async function quit() {
  for (let round = 0; round < 3 && mains().length; round++) {
    for (const { pid } of mains()) {
      if (round === 0) helper(pid, "press", "Not now", "is");
      ran("/bin/kill", [round < 2 ? "-TERM" : "-KILL", String(pid)]);
    }
    for (let i = 0; i < 16 && mains().length; i++) await sleep(500);
  }
  await sleep(1200);
}
/** Quits as a person does, with Clawtrate's own menu command, and says when that didn't do. */
async function quitByMenu(pid) {
  ran("/usr/bin/osascript", [
    "-e",
    `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`,
    "-e",
    'tell application "System Events" to keystroke "q" using command down',
  ]);
  for (let i = 0; i < 20 && mains().some((m) => m.pid === pid); i++) await sleep(500);
  if (mains().some((m) => m.pid === pid)) {
    say("⌘Q didn't end it; on screen:", dialog(read(pid)));
    await quit();
  }
  await sleep(1000);
}
const settings = async (pid, name) => {
  ran("/usr/bin/osascript", [
    "-e",
    `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`,
    "-e",
    'tell application "System Events" to keystroke "," using command down',
  ]);
  await sleep(1800);
  if (!press(pid, "Updates") && !press(pid, "Updates", "starts")) say(`${name}: no Updates row to press`);
  await sleep(1200);
  const text = read(pid);
  keep(`${name}-settings`, text);
  return text;
};

/** Clicks at a point of the screen. */
const click = (x, y) =>
  sh(
    "/usr/bin/osascript",
    "-l",
    "JavaScript",
    "-e",
    `ObjC.import("CoreGraphics"); const at = $.CGPointMake(${x}, ${y}); for (const kind of [$.kCGEventMouseMoved, $.kCGEventLeftMouseDown, $.kCGEventLeftMouseUp]) { $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, kind, at, $.kCGMouseButtonLeft)); delay(0.15); } "clicked"`,
  );
const biggest = (pid) =>
  windows().filter((w) => w.pid === pid).sort((a, b) => b.bounds.Width * b.bounds.Height - a.bounds.Width * a.bounds.Height)[0];
/** Types a message into the open chat and sends it, as a person does. */
async function type(pid, text) {
  ran("/usr/bin/osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`]);
  await sleep(600);
  const { X, Y, Width, Height } = biggest(pid).bounds;
  click(X + Width * 0.6, Y + Height - 40);
  await sleep(500);
  ran("/usr/bin/osascript", ["-e", `tell application "System Events" to keystroke "${text}"`]);
  await sleep(700);
  shot("typed");
  ran("/usr/bin/osascript", ["-e", 'tell application "System Events" to key code 36']);
}
const openBot = (pid) => press(pid, "Juniper") || press(pid, "Juniper,", "starts");
const PROGRAMS = ["/opt/homebrew/bin/codex", "/usr/local/bin/codex"];
/** The repo's stand-in agent where a person's would be; `endless`: it begins an answer and never ends it. */
function agent(endless) {
  const own = readFileSync(join(HERE, "background-update", "stand-in-codex.mjs"), "utf8");
  const from = own.indexOf("      const item = {");
  const to = own.indexOf("    default:");
  if (from < 0 || to < from) throw new Error("the stand-in agent looks different");
  const file = join(tmpdir(), "stand-in-codex.mjs");
  writeFileSync(file, endless ? `${own.slice(0, from)}      return;\n    }\n${own.slice(to)}` : own);
  if (!existsSync(join(tmpdir(), "agent-is-mine")) && PROGRAMS.some((each) => existsSync(each))) throw new Error("this Mac has a codex already");
  writeFileSync(join(tmpdir(), "agent-is-mine"), "");
  const program = join(tmpdir(), "codex");
  writeFileSync(program, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex-cli 0.200.0"; exit; fi\nexec "${process.execPath}" "${file}" "$@"\n`, { mode: 0o755 });
  for (const each of PROGRAMS) ran("/usr/bin/sudo", ["-n", "/bin/cp", program, each]);
}
const noAgent = () => ran("/usr/bin/sudo", ["-n", "/bin/rm", "-f", ...PROGRAMS]);
/** Settings › Appearance, and the theme it says is in use. */
async function theme(pid, name) {
  ran("/usr/bin/osascript", [
    "-e",
    `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`,
    "-e",
    'tell application "System Events" to keystroke "," using command down',
  ]);
  await sleep(1800);
  press(pid, "Appearance");
  await sleep(1500);
  const text = read(pid);
  keep(`${name}-appearance`, text);
  const all = words(text);
  return all[all.indexOf("Current theme") + 1] ?? null;
}
const SAID = "Water the tomatoes.";
const ANSWER = "The stand-in agent answered.";
/** The bot, its chat and the changed setting, as the window shows them. */
async function mine(pid, name) {
  helper(pid, "reveal");
  await sleep(2500);
  openBot(pid);
  await sleep(2500);
  const text = read(pid);
  keep(`${name}-mine`, text);
  const has = (what) => (text.includes(what) ? "there, ok" : "!! not there");
  shot(`${name}-mine`);
  const used = await theme(pid, name);
  say(`${name}: Juniper`, has("Juniper"), "| the message", has(SAID), "| the answer", has(ANSWER), "| the theme in use:", used, used === "Ocean" ? "(as set, ok)" : "(!! not Ocean)", shot(`${name}-theme`));
  press(pid, "Back to chats");
  await sleep(800);
}
/** Every file of an app: rights, size, link and contents, and the marks on it apart. */
const prints = {};
function print(app, name) {
  const files = ran("/bin/sh", ["-c", `cd "${app}" && /usr/bin/find . -exec /usr/bin/stat -f '%Sp %z %N %Y' {} + | sort; /usr/bin/find . -type f -print0 | xargs -0 /usr/bin/shasum -a 256 | sort -k2`], { maxBuffer: 1 << 26 }).text;
  const marks = ran("/bin/sh", ["-c", `cd "${app}" && /usr/bin/xattr -r . | sort`], { maxBuffer: 1 << 26 }).text;
  mkdirSync(join(out, "prints"), { recursive: true });
  writeFileSync(join(out, "prints", `${name}.txt`), files);
  writeFileSync(join(out, "prints", `${name}-marks.txt`), marks);
  const kinds = {};
  for (const line of marks.split("\n").filter(Boolean)) {
    const kind = line.split(": ").at(-1);
    kinds[kind] = (kinds[kind] ?? 0) + 1;
  }
  prints[name] = { files, kinds };
  say(`${name}: ${files.split("\n").length} lines about its files; marks:`, JSON.stringify(kinds));
}

// ---- the Mac before a step --------------------------------------------------------------------
const version = (app) =>
  existsSync(app)
    ? sh("/usr/bin/plutil", "-extract", "CFBundleShortVersionString", "raw", "-o", "-", join(app, "Contents", "Info.plist"))
    : "none";
const mark = (app) => ran("/usr/bin/xattr", ["-p", "com.apple.quarantine", app]);
const unzip = (which, folder) => sh("/usr/bin/ditto", "-x", "-k", join(zips, `${which}.zip`), folder);
/** Downloaded and already allowed once: Apple hasn't checked a test build, so macOS would refuse it. */
let MARK = "00c3";
const download = () => {
  rmSync(DOWN, { recursive: true, force: true });
  unzip("this", join(HOME, "Downloads"));
  const value = `${MARK};${Math.floor(Date.now() / 1000).toString(16)};Safari;${crypto.randomUUID().toUpperCase()}`;
  sh("/usr/bin/xattr", "-w", "-r", "com.apple.quarantine", value, DOWN);
};
const stages = () => readdirSync("/Applications").filter((n) => n.startsWith(".clawtrate-move-"));
const inTrash = () => ran("/bin/ls", ["-1", TRASH]).text;
async function prepare(name, { data = "fresh", there = null } = {}) {
  await quit();
  for (const path of [DATA, APPS, ...stages().map((n) => join("/Applications", n))])
    rmSync(path, { recursive: true, force: true });
  ran("/bin/sh", ["-c", `rm -rf "${TRASH}"/Clawtrate*`]);
  if (data === "bot" && existsSync(KEPT)) cpSync(KEPT, DATA, { recursive: true, verbatimSymlinks: true });
  if (there) unzip(there, "/Applications");
  download();
  say(`---- ${name}: data ${data}, in Applications ${there ? version(APPS) : "nothing"}, in Downloads ${version(DOWN)}`);
}
const dark = (on) =>
  sh("/usr/bin/osascript", "-e", `tell application "System Events" to tell appearance preferences to set dark mode to ${on}`);

/** From a press to the end of the first process, the new one and its first window. */
async function timed(pid, label, name) {
  const from = Date.now();
  if (!press(pid, label)) {
    say(`${name}: no "${label}" to press:`, dialog(read(pid)), shot(`${name}-no-button`));
    return null;
  }
  const at = Date.now();
  let gone, came, seen, asked;
  let pictured = false;
  while (Date.now() - at < 120_000 && !seen) {
    const now = mains();
    if (!gone && !now.some((m) => m.pid === pid)) gone = Date.now();
    const next = now.find((m) => m.pid !== pid);
    if (next && !came) came = { ...next, when: Date.now() };
    if (came) {
      if (windows().some((w) => w.pid === came.pid && w.bounds.Height > 200)) seen = Date.now();
    } else if (!pictured && Date.now() - at > 700) {
      pictured = true;
      shot(`${name}-meanwhile`);
    } else if (!asked && macAsks(name)) asked = true;
    if (!came && Date.now() - at > 25_000 && now.some((m) => m.pid === pid)) break;
    await sleep(50);
  }
  const s = (when) => (when ? `${((when - at) / 1000).toFixed(1)} s` : "never");
  say(
    `${name}: "${label}" pressed (the press itself took ${((at - from) / 1000).toFixed(1)} s); the first process ended after ${s(gone)}, the new one began after ${s(came?.when)}, its window came after ${s(seen)}`,
  );
  if (macAsks(name)) asked = true;
  if (!came) {
    const text = read(pid);
    keep(`${name}-stayed`, text);
    say(`${name}: it didn't go. On screen:`, dialog(text), shot(`${name}-stayed`));
  }
  return { pid: came?.pid ?? null, at: came?.at, asked };
}

/** Everything that has to hold after a move. */
async function moved(result, name, { told = true } = {}) {
  if (!result?.pid) return null;
  say(`${name}: runs from`, result.at, result.at === APPS ? "ok" : "!! not Applications");
  const m = mark(APPS);
  say(`${name}: the download's mark in Applications:`, m.ok ? `!! ${m.text}` : "none, ok");
  const v = ran("/usr/bin/codesign", ["--verify", "--deep", "--strict", APPS]);
  say(`${name}: signature:`, v.ok ? "ok" : `!! ${v.text}`);
  say(`${name}: left of the move:`, stages().join(", ") || "nothing, ok", "| copy in Downloads:", existsSync(DOWN) ? "still there, ok" : "!! gone");
  say(`${name}: version there`, version(APPS), "| in the Trash:", inTrash() || "nothing");
  // The regular update check of every release begins with a copy that ditto put there with no mark.
  const like = join(tmpdir(), "as-install-sh");
  rmSync(like, { recursive: true, force: true });
  unzip("this", like);
  const differs = ran("/usr/bin/diff", ["-rq", join(like, "Clawtrate.app"), APPS]);
  const listing = (app) => ran("/bin/sh", ["-c", `cd "${app}" && /usr/bin/find . -exec /usr/bin/stat -f '%Sp %z %N' {} + | sort`]).text;
  const rights = listing(join(like, "Clawtrate.app")) === listing(APPS);
  const marks = ran("/bin/sh", ["-c", `/usr/bin/xattr -r "${APPS}" | sed 's/.*: //' | sort | uniq -c`]).text;
  say(`${name}: the same as the copy install.sh makes:`, differs.ok && rights ? "ok" : `!! ${differs.text.slice(0, 300)} rights ${rights}`, "| marks on it:", marks || "none");
  say(`${name}: what macOS ties permissions to:`, sh("/usr/bin/codesign", "-d", "-r-", APPS).split("\n").filter((l) => /designated/.test(l)).join(" "));
  print(APPS, `${name}-moved`);
  helper(result.pid, "reveal");
  if (told) {
    const text = await until(result.pid, "Clawtrate is in Applications now.", 30, `${name}-told`);
    if (text) {
      await sleep(600);
      keep(`${name}-told`, text);
      say(`${name}: says:`, dialog(text), shot(`${name}-told`));
      press(result.pid, "OK");
      await sleep(1000);
    }
    await quitByMenu(result.pid);
    const again = await open(APPS, `${name}-again`);
    await sleep(12_000);
    const second = read(again);
    say(`${name}: opened again, it says that once more:`, second.includes("is in Applications now") ? "!! yes" : "no, ok");
    keep(`${name}-again`, second);
    return again;
  }
  return result.pid;
}
const loginItems = () =>
  ran("/usr/bin/sudo", ["-n", "/usr/bin/sfltool", "dumpbtm"])
    .text.split(/\n(?=\s*#\d+:)/)
    .filter((each) => /clawtrate/i.test(each))
    .map((each) =>
      each
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => /^(Name|Type|Disposition|Identifier|URL|Bundle Identifier|Executable Path):/.test(l))
        .join("; "),
    );
const copiesMacKnows = () =>
  sh(
    "/usr/bin/osascript",
    "-l",
    "JavaScript",
    "-e",
    'ObjC.import("AppKit"); const u=$.NSWorkspace.sharedWorkspace.URLsForApplicationsWithBundleIdentifier("dev.clawtrate.desktop"); const r=[]; for(let i=0;i<u.count;i++) r.push(ObjC.unwrap(u.objectAtIndex(i).path)); r.join("\\n")',
  )
    .split("\n")
    .join(" | ");
const picture = (app) => (existsSync(app) ? `${lstatSync(app).ino}/${version(app)}` : "none");
/** Opens the copy in Downloads and waits for one question. */
async function asked(name, wanted, seconds = 40) {
  const pid = await open(DOWN, name);
  const text = await until(pid, wanted, seconds, name);
  if (text) {
    await sleep(700);
    keep(name, text);
    say(`${name}: asks:`, dialog(text), "|", shot(name));
  }
  return { pid, text };
}

// ---- the steps ---------------------------------------------------------------------------------
const steps = {
  /** 1: with the port. It also makes the bot the later steps begin with. */
  async 1() {
    await prepare("1 the page, driven");
    ran("/usr/bin/open", [DOWN, "--args", `--user-data-dir=${DATA}`, "--remote-debugging-port=0"]);
    const file = join(DATA, "DevToolsActivePort");
    for (let i = 0; i < 90 && !(existsSync(file) && readFileSync(file, "utf8").includes("\n")); i++) {
      if (i % 5 === 4) macAsks("1");
      await sleep(1000);
    }
    if (!existsSync(file)) throw new Error(`no window ${shot("1-no-window")}`);
    say("1: runs from", mains()[0]?.at);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${readFileSync(file, "utf8").split("\n")[0]}`);
    let page;
    for (let i = 0; i < 60 && !page; i++) {
      page = browser.contexts()[0]?.pages().find((p) => !p.url().startsWith("devtools:"));
      if (!page) await sleep(500);
    }
    await page.waitForFunction(() => typeof window.clawtrateHost?.desktopUpdates?.get === "function", null, { timeout: 60_000 });
    await sleep(6000);
    const made = await page.evaluate(async () => {
      const host = window.clawtrateHost;
      const c = (await host.hello()).state.connection;
      await host.send({
        type: "createBot",
        name: "Juniper",
        avatar: null,
        account: null,
        provider: "codex",
        model: "gpt-5",
        effort: null,
        job: "Keeps the garden.",
        stamp: { gatewayId: c.gatewayId, target: c.target },
      });
      await new Promise((ok) => setTimeout(ok, 2500));
      return (await host.hello()).state.bots?.map((b) => b.name).join(", ");
    }).catch((e) => String(e).slice(0, 300));
    say("1: bots:", made);
    const s = await page.evaluate(() => window.clawtrateHost.desktopUpdates.get());
    say("1: updates:", JSON.stringify({ running: s.runningVersion, state: s.state, install: s.install, byItself: s.installsByItself }));
    await page.keyboard.press("Meta+Comma");
    await sleep(1500);
    await page.getByText("Updates", { exact: true }).first().click({ timeout: 8000 }).catch((e) => say("1:", String(e).slice(0, 140)));
    await sleep(1200);
    await page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-1-settings-updates.png`) });
    say("1: a button Move to Applications in Settings › Updates:", await page.getByRole("button", { name: "Move to Applications" }).count());
    await browser.close().catch(() => {});
    await quit();
    rmSync(KEPT, { recursive: true, force: true });
    cpSync(DATA, KEPT, { recursive: true, verbatimSymlinks: true, filter: (p) => !/Singleton|DevToolsActivePort|\.sock$/.test(p) });
    say("1: kept its data for the later steps:", readdirSync(KEPT).join(" "));
  },
  /** 1b: a message with its answer and another theme, in a plain start from Applications, kept for later. */
  async "1b"() {
    dark(true);
    await prepare("1b a chat and a changed setting", { data: "bot", there: "this" });
    agent(false);
    try {
      const pid = await open(APPS, "1b");
      await sleep(9000);
      if (!openBot(pid)) say("1b: no Juniper to press:", words(read(pid)).slice(0, 12).join(" / "), shot("1b-no-bot"));
      await sleep(2000);
      await type(pid, SAID);
      await until(pid, ANSWER, 40, "1b-answer");
      say("1b: the theme before:", await theme(pid, "1b-before"));
      say("1b: Use Ocean:", press(pid, "Use Ocean"));
      await sleep(1500);
      press(pid, "Back to chats");
      await sleep(1000);
      await mine(pid, "1b");
      await quitByMenu(pid);
      rmSync(KEPT, { recursive: true, force: true });
      cpSync(DATA, KEPT, { recursive: true, verbatimSymlinks: true, filter: (p) => !/Singleton|DevToolsActivePort|\.sock$/.test(p) });
      // The later steps begin as before the first question and the first login item.
      for (const each of ["move-asked", "login-item-added"]) rmSync(join(KEPT, each), { force: true });
      say("1b: login items cleared for the steps after:", ran("/usr/bin/sudo", ["-n", "/usr/bin/sfltool", "resetbtm"]).text || "ok");
    } finally {
      noAgent();
    }
  },
  /** 2: the question, dark and light; Not now; not asked again. */
  async 2() {
    dark(true);
    await prepare("2 the question, dark");
    const first = await asked("2-question-dark", "Move Clawtrate to Applications?");
    say("2: a window of the app before the question:", windows().filter((w) => w.pid === first.pid).map((w) => `${w.title ?? ""} ${w.bounds.Width}x${w.bounds.Height}`).join(" | "));
    say("2: Not now:", press(first.pid, "Not now"));
    await sleep(9000);
    const after = read(first.pid);
    keep("2-after-not-now", after);
    say("2: then the window has:", words(after).slice(0, 8).join(" / "), shot("2-after-not-now"));
    await quitByMenu(first.pid);
    const second = await open(DOWN, "2-second-start");
    await sleep(12_000);
    const text = read(second);
    say("2: asked again at the second start:", text.includes("Move Clawtrate to Applications?") ? "!! yes" : "no, ok", shot("2-second-start"));
    keep("2-second-start", text);
  },
  /** 4: Move from the question, in light, on a new data folder. */
  async 4() {
    dark(false);
    await prepare("4 Move from the question, light");
    const { pid, text } = await asked("4-question-light", "Move Clawtrate to Applications?");
    if (!text) return;
    await moved(await timed(pid, "Move", "4-move"), "4");
    dark(true);
  },
  /** 3 and 9: the move from Settings with a bot there, and the login item before and after. */
  async 3() {
    await prepare("3 the move from Settings, with a bot", { data: "bot" });
    const { pid, text } = await asked("3-question", "Move Clawtrate to Applications?");
    if (text) press(pid, "Not now");
    await sleep(10_000);
    say("9: login items before the move:", loginItems().join(" || ") || "none");
    await mine(pid, "3-before");
    const page = await settings(pid, "3");
    say("3: Settings › Updates:", words(page).filter((w) => /updat|appl|move/i.test(w)).slice(0, 12).join(" / "), shot("3-settings"));
    const result = await timed(pid, "Move to Applications", "3-move");
    const now = await moved(result, "3");
    if (now) {
      await mine(now, "3-after");
      await sleep(4000);
      say("9: login items after the move:", loginItems().join(" || ") || "none");
    }
  },
  /** 5: the old copy opened again, right after step 3. */
  async 5() {
    if (version(APPS) === "none") {
      await prepare("5 the old copy again", { data: "bot", there: "this" });
    } else {
      await quit();
      say("---- 5 the old copy opened again after the move");
    }
    const before = [picture(APPS), inTrash()].join(" ");
    const wanted = "Clawtrate is already in Applications.";
    const one = await asked("5-already-there", wanted);
    if (one.text) say("5: Not now:", press(one.pid, "Not now"));
    await sleep(8000);
    say("5: then runs from", mains()[0]?.at);
    await settings(one.pid, "5");
    if (press(one.pid, "Move to Applications")) {
      const again = await until(one.pid, wanted, 12, "5-from-settings");
      if (again) say("5: from Settings it says the same", shot("5-from-settings"));
      press(one.pid, "Not now");
    } else say("5: no Move to Applications in Settings");
    await quit();
    const two = await asked("5-second-start", wanted);
    if (two.text) {
      const result = await timed(two.pid, "Open it", "5-open-it");
      say("5: Open it opened", result?.at);
    }
    say("5: Applications and the Trash unchanged:", before === [picture(APPS), inTrash()].join(" ") ? "ok" : `!! ${before} → ${picture(APPS)} ${inTrash()}`);
  },
  /** 6: an older one of the same signature there, and which copies macOS knows afterwards. */
  async 6() {
    await prepare("6 an older one is there", { data: "bot", there: "older" });
    const old = await open(APPS, "6-older-once");
    await sleep(8000);
    await quitByMenu(old);
    say("6: macOS knows:", copiesMacKnows());
    const { pid, text } = await asked("6-question", "Move Clawtrate to Applications?");
    if (!text) return;
    const result = await timed(pid, "Move", "6-move");
    if (result?.asked) say("!! 6: macOS showed something during the move. Stopping this step here.");
    await moved(result, "6", { told: false });
    say("6: macOS knows after the move:", copiesMacKnows());
    if (result?.asked) return;
    const text2 = result?.pid ? await until(result.pid, "Clawtrate is in Applications now.", 25, "6-told") : null;
    if (text2) press(result.pid, "OK");
    say("6: Finder deletes the copy in Downloads:", sh("/usr/bin/osascript", "-e", `tell application "Finder" to delete (POSIX file "${DOWN}" as alias)`));
    await sleep(3000);
    say("6: copy in Downloads:", existsSync(DOWN) ? "still there" : "gone", "| in the Trash:", inTrash().split("\n").join(", "), "| macOS knows:", copiesMacKnows());
  },
  /** 7: a newer one there. */
  async 7() {
    await prepare("7 a newer one is there", { data: "bot", there: "newer" });
    const before = picture(APPS);
    const wanted = "A newer Clawtrate is already in Applications.";
    const one = await asked("7-newer", wanted);
    if (one.text) say("7: Not now:", press(one.pid, "Not now"));
    await sleep(6000);
    await quit();
    const two = await asked("7-second-start", wanted);
    if (two.text) say("7: Open it opened", (await timed(two.pid, "Open it", "7-open-it"))?.at);
    say("7: unchanged:", before === picture(APPS) ? `ok (${version(APPS)})` : `!! ${before} → ${picture(APPS)}`);
  },
  /** 8: moved in Finder while it is open. */
  async 8() {
    await prepare("8 moved in Finder while it's open", { data: "bot" });
    const { pid, text } = await asked("8-question", "Move Clawtrate to Applications?");
    if (text) press(pid, "Not now");
    await sleep(8000);
    const keys = (what) => sh("/usr/bin/osascript", "-e", `tell application "System Events" to ${what}`);
    sh("/usr/bin/osascript", "-e", 'tell application "Finder" to activate');
    sh("/usr/bin/open", "-R", DOWN);
    await sleep(2500);
    keys('keystroke "c" using command down');
    await sleep(800);
    sh("/usr/bin/open", "/Applications");
    await sleep(2500);
    keys('keystroke "v" using {command down, option down}');
    for (let i = 0; i < 90 && !existsSync(join(APPS, "Contents", "MacOS", "Clawtrate")); i++) await sleep(500);
    await sleep(3000);
    macAsks("8-finder");
    say("8: Finder moved it:", existsSync(APPS), "| still in Downloads:", existsSync(DOWN), "| mark:", mark(APPS).text, "|", shot("8-finder"));
    const passes = ran("/usr/bin/codesign", ["--verify", "--deep", APPS]);
    say("8: its signature:", passes.ok ? "ok" : `!! ${passes.text}`);
    if (existsSync(APPS)) print(APPS, "dragged");
    const wanted = "Clawtrate is in Applications now.";
    const from = Date.now();
    ran("/usr/bin/open", [APPS], { env: PLAIN_ENV() });
    const said = await until(pid, wanted, 25, "8-arrived");
    say("8: processes:", mains().map((m) => m.at).join(" | "));
    if (said) {
      say(`8: asked ${((Date.now() - from) / 1000).toFixed(1)} s after opening it there:`, dialog(said), shot("8-arrived"));
      keep("8-arrived", said);
      say("8: Not now:", press(pid, "Not now"));
      await sleep(2000);
      ran("/usr/bin/open", [APPS], { env: PLAIN_ENV() });
      await sleep(8000);
      const front = read(pid);
      say("8: asked again when it comes forward:", dialog(front).includes("Quit and open it again") ? "!! yes" : "no, ok", shot("8-forward-again"));
      const page = await settings(pid, "8");
      say("8: Settings › Updates:", words(page).filter((w) => /appl|quit|updat/i.test(w)).slice(0, 12).join(" / "), shot("8-settings"));
      const result = await timed(pid, "Quit and open", "8-quit-and-open");
      if (result?.pid) {
        helper(result.pid, "reveal");
        await sleep(12_000);
        const last = read(result.pid);
        keep("8-new-one", last);
        say("8: runs from", result.at, "| says the other copy can go:", last.includes("delete the other copy") ? "!! yes" : "no, ok", shot("8-new-one"));
        say("9: login items after Finder's move:", loginItems().join(" || ") || "none");
      }
    }
  },
  /** 10: ended in the middle of the copying, asked nicely and not; then between the two renames. */
  async 10() {
    for (const how of ["TERM", "KILL"]) {
      const name = `10-${how.toLowerCase()}`;
      await prepare(`10 ended while it copies (${how})`, { data: "bot", there: "older" });
      const before = picture(APPS);
      const { pid, text } = await asked(name, "Move Clawtrate to Applications?");
      if (!text) continue;
      // Watched from beside: the press answers only after the copying has begun.
      const from = Date.now();
      const pressed = spawn("/usr/bin/osascript", [join(HERE, "background-update", "window.applescript"), String(pid), "press", "Move", "is"]);
      let copying = false;
      while (Date.now() - from < 20_000 && !copying) {
        copying = stages().some((n) => existsSync(join("/Applications", n, "new", "Clawtrate.app", "Contents")));
        if (!copying) await sleep(5);
      }
      ran("/bin/kill", [`-${how}`, String(pid)]);
      const at = Date.now() - from;
      for (let i = 0; i < 40 && mains().some((m) => m.pid === pid); i++) await sleep(250);
      pressed.kill();
      say(`10 ${how}: ended ${copying ? "while it copied" : "!! not while it copied"}, ${(at / 1000).toFixed(1)} s after the press; the one in Applications:`, before === picture(APPS) ? "unchanged, ok" : `!! ${before} → ${picture(APPS)}`, "| left there:", stages().join(", ") || "nothing");
      await sleep(3000);
      if (mains().length) say(`10 ${how}: runs now:`, mains().map((m) => m.at).join(" | "));
      await quit();
      const next = await open(APPS, `${name}-next-start`);
      await sleep(9000);
      say(`10 ${how}: after the next start from Applications, left there:`, stages().join(", ") || "nothing, ok", "| the one there:", before === picture(APPS) ? "unchanged, ok" : `!! ${picture(APPS)}`, "| in the Trash:", inTrash() || "nothing");
      await quitByMenu(next);
    }
    await prepare("10 cut off between the two renames", { data: "bot", there: "older" });
    const before = picture(APPS);
    const stage = "/Applications/.clawtrate-move-abc123";
    mkdirSync(join(stage, "old"), { recursive: true });
    mkdirSync(join(stage, "new"));
    renameSync(APPS, join(stage, "old", "Clawtrate.app"));
    const { pid, text } = await asked("10-between", "Move Clawtrate to Applications?");
    say("10: between the renames: Applications has", version(APPS), before === picture(APPS) ? "(the old one is back, ok)" : "(not the old one)", "| left there:", stages().join(", ") || "nothing");
    if (text) await moved(await timed(pid, "Move", "10-between-move"), "10-between", { told: false });
  },
  /** 11: a bot at work. The stand-in agent begins an answer and never ends it. */
  async 11() {
    agent(true);
    try {
      await prepare("11 a bot at work", { data: "bot" });
      const { pid, text } = await asked("11-question", "Move Clawtrate to Applications?");
      if (text) press(pid, "Not now");
      await sleep(9000);
      openBot(pid);
      await sleep(1500);
      await type(pid, "And the beans.");
      await sleep(6000);
      const chat = read(pid);
      keep("11-chat", chat);
      say("11: the chat:", words(chat).filter((w) => /tomato|work|stop|juniper/i.test(w)).slice(0, 10).join(" / "), shot("11-chat"));
      await settings(pid, "11");
      const move = () => press(pid, "Move to Applications");
      say("11: pressed Move to Applications:", move());
      const question = await until(pid, "still working", 15, "11-working");
      if (!question) return say("11: runs", mains().map((m) => m.at).join(" | "), "| there", version(APPS));
      say("11: asks:", dialog(question), shot("11-working"));
      say("11: Cancel:", press(pid, "Cancel"));
      await sleep(4000);
      say("11: after Cancel, in Applications:", version(APPS), "| left there:", stages().join(", ") || "nothing", "| still runs:", mains().some((m) => m.pid === pid));
      move();
      if (await until(pid, "still working", 15, "11-working-again")) await moved(await timed(pid, "Quit and stop", "11-quit-and-stop"), "11", { told: false });
      await sleep(3000);
      shot("11-after");
    } finally {
      noAgent();
    }
  },
  /** 12: macOS refuses the swap itself: the old app may not be moved away, from before or from while it copies. */
  async 12() {
    for (const when of ["before", "while it copies"]) {
      const name = when === "before" ? "12-refused" : "12-refused-late";
      await prepare(`12 the old one can't be moved away, ${when}`, { data: "bot", there: "older" });
      const like = join(tmpdir(), "the-older-one");
      rmSync(like, { recursive: true, force: true });
      unzip("older", like);
      const before = picture(APPS);
      try {
        if (when === "before") {
          say("12: may not be moved away:", sh("/bin/chmod", "+a", "everyone deny delete", APPS) || "set");
          try {
            renameSync(APPS, `${APPS}-try`);
            renameSync(`${APPS}-try`, APPS);
            say("!! 12: it can be moved all the same, so this shows nothing");
          } catch (error) {
            say("12: moving it away by hand says", error.code);
          }
        }
        const { pid, text } = await asked(name, when === "before" ? /Move Clawtrate to Applications\?|drag it to Applications/ : "Move Clawtrate to Applications?");
        if (!text?.includes("Move Clawtrate to Applications?")) {
          say("12: it doesn't offer the move there");
          press(pid, "OK");
        } else {
          const pressed = spawn("/usr/bin/osascript", [join(HERE, "background-update", "window.applescript"), String(pid), "press", "Move", "is"]);
          if (when !== "before") {
            const from = Date.now();
            let copying = false;
            while (Date.now() - from < 20_000 && !copying) {
              copying = stages().some((n) => existsSync(join("/Applications", n, "new", "Clawtrate.app", "Contents")));
              if (!copying) await sleep(5);
            }
            say("12: locked while it copies:", copying, sh("/usr/bin/chflags", "uchg", APPS) || "set");
          }
          const told = await until(pid, "Couldn't move it.", 60, name);
          pressed.kill();
          if (told) say("12: says:", dialog(told), shot(`${name}-told`));
          press(pid, "OK");
        }
        await sleep(6000);
        const same = ran("/usr/bin/diff", ["-rq", join(like, "Clawtrate.app"), APPS]);
        const holds = ran("/usr/bin/codesign", ["--verify", "--deep", "--strict", APPS]);
        say("12: the old one there:", before === picture(APPS) && same.ok ? "the same, whole, ok" : `!! ${before} → ${picture(APPS)} ${same.text.slice(0, 200)}`, "| signature:", holds.ok ? "ok" : `!! ${holds.text}`, "| left there:", stages().join(", ") || "nothing, ok", "| in the Trash:", inTrash() || "nothing, ok", "| runs:", mains().map((m) => m.at).join(" | "));
        shot(`${name}-after`);
      } finally {
        sh("/usr/bin/chflags", "nouchg", APPS);
        sh("/bin/chmod", "-N", APPS);
      }
    }
  },
  /** 13: whether this Mac protects apps at all: another program tries to move one away. */
  async 13() {
    const own = join(tmpdir(), "control");
    mkdirSync(own, { recursive: true });
    const program = join(own, "node");
    cpSync(process.execPath, program);
    const attempt = async (name) => {
      const said = join(own, `${name}.txt`);
      rmSync(said, { force: true });
      // Started by launchd, so that it answers for itself and not for the job that runs this script.
      const what = `const fs=require("fs");let r;try{fs.writeFileSync("${APPS}/Contents/control","");fs.rmSync("${APPS}/Contents/control");r="wrote into it"}catch(e){r="writing into it: "+e.code}try{fs.renameSync("${APPS}","${APPS}-moved");fs.renameSync("${APPS}-moved","${APPS}");r+=", moved it away and back"}catch(e){r+=", moving it away: "+e.code}fs.writeFileSync("${said}",r)`;
      ran("/bin/launchctl", ["submit", "-l", `try.control.${name}`, "--", program, "-e", what]);
      for (let i = 0; i < 40 && !existsSync(said); i++) await sleep(500);
      ran("/bin/launchctl", ["remove", `try.control.${name}`]);
      await sleep(1500);
      const asked = macAsks(`13-${name}`);
      const log = ran("/usr/bin/log", ["show", "--last", "1m", "--info", "--style", "compact", "--predicate", 'eventMessage CONTAINS "SystemPolicyAppBundles" OR (process == "kernel" AND eventMessage CONTAINS "Clawtrate.app" AND eventMessage CONTAINS "deny")']).text.split("\n").slice(1);
      say(`13: another program and ${name}:`, existsSync(said) ? readFileSync(said, "utf8") : "no answer", "| macOS asked:", asked, "| lines in macOS's log:", log.length, log[0]?.slice(0, 200) ?? "");
    };
    await prepare("13 the control: a test-signed one", { there: "older" });
    await quitByMenu(await open(APPS, "13-older").then(async (pid) => (await sleep(7000), pid)));
    await attempt("the-test-signed-one");
    await prepare("13 the control: a released one");
    const zip = join(own, "released.zip");
    const got = ran("/usr/bin/curl", ["-fsSL", "-o", zip, `https://github.com/sidebandstudio/clawtrate/releases/download/v${RELEASED}/Clawtrate-${RELEASED}-mac-arm64.zip`]);
    if (!got.ok) return say("13: no released one:", got.text);
    sh("/usr/bin/ditto", "-x", "-k", zip, "/Applications");
    say("13: released", version(APPS), sh("/usr/sbin/spctl", "--assess", "--type", "execute", "--verbose=2", APPS).split("\n").join(" "));
    await quitByMenu(await open(APPS, "13-released").then(async (pid) => (await sleep(9000), pid)));
    await attempt("the-released-one");
  },
  /** 14: a newer one comes to Applications while the question is open. */
  async 14() {
    await prepare("14 a newer one comes while the question is open", { data: "bot" });
    const { pid, text } = await asked("14-question", "Move Clawtrate to Applications?");
    if (!text) return;
    unzip("newer", "/Applications");
    const before = picture(APPS);
    const at = Date.now();
    press(pid, "Move");
    const said = (await until(pid, /already in Applications|Couldn't move it/, 60, "14-answer")) ?? "";
    say(`14: it answered ${((Date.now() - at) / 1000).toFixed(1)} s after Move`);
    keep("14-after", said);
    say("14: after Move, in Applications:", before === picture(APPS) ? `the newer one still (${version(APPS)}), ok` : `!! ${before} → ${picture(APPS)}`, "| left there:", stages().join(", ") || "nothing, ok", "| says:", dialog(said), "| runs:", mains().map((m) => m.at).join(" | "), shot("14-after"));
    const offers = said.includes("A newer Clawtrate is already in Applications.");
    say("14: it offers the newer one:", offers ? "yes, ok" : "!! no");
    if (offers) {
      press(pid, "Open it");
      await sleep(5000);
      say("14: Open it opened", mains().map((m) => m.at).join(" | "), "| version there", version(APPS), shot("14-opened"));
    }
  },
  /** 15: it was dragged to Applications, and is gone again when Quit and open is pressed. */
  async 15() {
    await prepare("15 gone again before Quit and open", { data: "bot" });
    const { pid, text } = await asked("15-question", "Move Clawtrate to Applications?");
    if (text) press(pid, "Not now");
    await sleep(8000);
    unzip("this", "/Applications");
    ran("/usr/bin/open", [APPS], { env: PLAIN_ENV() });
    if (!(await until(pid, "Clawtrate is in Applications now.", 25, "15-arrived"))) return;
    await sleep(600);
    rmSync(APPS, { recursive: true, force: true });
    say("15: Quit and open:", press(pid, "Quit and open"));
    const said = await until(pid, "Move Clawtrate to Applications?", 15, "15-gone");
    say("15: with it gone, it", said ? `asks: ${dialog(said)}` : "!! doesn't ask to move", "| in Applications:", version(APPS), "| runs:", mains().map((m) => m.at).join(" | "), shot("15-gone"));
    if (said) press(pid, "Not now");
  },
  /** 16: the small window while it moves: dark and light, Command-W, Command-Q, refused, and none from Settings. */
  async 16() {
    const key = (pid, k) =>
      ran("/usr/bin/osascript", [
        ...["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`],
        ...["-e", `tell application "System Events" to keystroke "${k}" using command down`],
      ]);
    /**
     * Presses Move and says when a window came and went and when the app ended. The windows are read by one
     * process of its own every 40 ms, from the window server alone, so nothing here waits for the app.
     */
    const watched = async (pid, name, { label = "Move", at = {} } = {}) => {
      const before = new Set(windows().filter((w) => w.pid === pid).map((w) => w.id));
      const eye = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", `ObjC.import("CoreGraphics"); ObjC.import("Foundation"); const until = Date.now() + 30000; let last = null; const out = $.NSFileHandle.fileHandleWithStandardOutput; while (Date.now() < until) { const list = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID); const n = $.CFArrayGetCount(list); const own = []; for (let i = 0; i < n; i++) { const w = ObjC.castRefToObject($.CFArrayGetValueAtIndex(list, i)); const v = (k) => ObjC.unwrap(w.objectForKey($(k))); if (v("kCGWindowOwnerPID") !== ${pid}) continue; const b = ObjC.deepUnwrap(w.objectForKey($("kCGWindowBounds"))); if (b.Height > 100) own.push([v("kCGWindowNumber"), v("kCGWindowName") ?? "", b.Width + "x" + b.Height + " at " + b.X + "," + b.Y]); } const now = JSON.stringify(own); if (now !== last) { last = now; out.writeData($(Date.now() + "\\t" + now + "\\n").dataUsingEncoding($.NSUTF8StringEncoding)); } delay(0.04); }`], { stdio: ["ignore", "pipe", "pipe"] });
      const changes = [];
      let rest = "";
      let trouble = "";
      eye.stderr.on("data", (d) => (trouble += d));
      eye.stdout.on("data", (d) => {
        const parts = (rest + d).split("\n");
        rest = parts.pop();
        for (const part of parts) {
          const [t, list] = part.split("\t");
          changes.push({ t: Number(t), own: JSON.parse(list).filter(([id]) => !before.has(id)) });
        }
      });
      for (let i = 0; i < 100 && !changes.length; i++) await sleep(50);
      const from = Date.now();
      const pressed = spawn("/usr/bin/osascript", [join(HERE, "background-update", "window.applescript"), String(pid), "press", label, "is"]);
      const left = { ...at };
      let gone, came, pictured;
      while (Date.now() - from < 28_000) {
        came ??= changes.find((c) => c.t >= from && c.own.some(([, title]) => title.startsWith("Moving")));
        if (came && !pictured && Date.now() - came.t > 250) {
          pictured = true;
          shot(`${name}-window`);
        }
        for (const [what, act] of Object.entries(left)) {
          if (came && Date.now() - came.t > 900) {
            delete left[what];
            const when = Date.now();
            act();
            say(`${name}: ${what} at ${((when - from) / 1000).toFixed(2)} s`);
          }
        }
        if (!mains().some((m) => m.pid === pid)) {
          gone = Date.now();
          break;
        }
        // Refused: another window took its place.
        if (came && changes.at(-1).own.length && !changes.at(-1).own.some(([, title]) => title.startsWith("Moving"))) break;
        await sleep(20);
      }
      await sleep(1500);
      eye.kill();
      pressed.kill();
      const s2 = (t) => (t === undefined ? "never" : `${((t - from) / 1000).toFixed(2)} s`);
      const went = came && changes.find((c) => c.t > came.t && !c.own.some(([, title]) => title.startsWith("Moving")));
      say(`${name}: the small window came at ${s2(came?.t)} and went at ${s2(went?.t)} after the press; the app ended at ${s2(gone)}`, came ? `| ${came.own.map(([, title, where]) => `"${title}" ${where}`).join(" | ")}` : "", trouble ? `| !! ${trouble.slice(0, 200)}` : "");
      for (const c of changes.filter((c) => c.t >= from)) say(`${name}:   ${s2(c.t)}: ${c.own.map(([, title, where]) => `"${title}" ${where}`).join(" | ") || "none of ours"}`);
      return { seen: came ? [came] : [], gone };
    };
    for (const mode of ["dark", "light"]) {
      dark(mode === "dark");
      await prepare(`16 the window, ${mode}`);
      const { pid, text } = await asked(`16-question-${mode}`, "Move Clawtrate to Applications?");
      if (!text) continue;
      const was = windows().find((w) => w.pid === pid)?.bounds;
      say(`16: the question stood at ${was?.X},${was?.Y} ${was?.Width}x${was?.Height}`);
      await watched(pid, `16-${mode}`, mode === "dark" ? { at: { "Command-W": () => key(pid, "w") } } : {});
      say(`16-${mode}: runs now: ${mains().map((m) => m.at).join(" | ") || "nothing"}`);
      await sleep(2500);
    }
    dark(true);
    await prepare("16 Command-Q while it copies", { there: "older" });
    const before = picture(APPS);
    const q = await asked("16-question-quit", "Move Clawtrate to Applications?");
    if (q.text) {
      await watched(q.pid, "16-quit", { at: { "Command-Q": () => key(q.pid, "q") } });
      await sleep(2000);
      say("16: after Command-Q the one in Applications:", before === picture(APPS) ? "unchanged, ok" : `!! ${before} → ${picture(APPS)}`, "| left there:", stages().join(", ") || "nothing", "| runs:", mains().map((m) => m.at).join(" | ") || "nothing, ok");
      await quit();
      const again = await asked("16-question-after-quit", "Move Clawtrate to Applications?");
      say("16: the next start asks again:", again.text ? "yes, ok" : "!! no", "| left there:", stages().join(", ") || "nothing, ok");
    }
    await prepare("16 refused", { there: "older" });
    try {
      sh("/bin/chmod", "+a", "everyone deny delete", APPS);
      const r = await asked("16-question-refused", "Move Clawtrate to Applications?");
      if (r.text) {
        await watched(r.pid, "16-refused");
        const told = await until(r.pid, "Couldn't move it.", 20, "16-refused");
        const now = windows().filter((w) => w.pid === r.pid);
        say("16: refused, it says:", told ? dialog(told) : "!! nothing", "| windows:", now.map((w) => `"${w.title ?? ""}" ${w.bounds.Width}x${w.bounds.Height}`).join(" | "), shot("16-refused-told"));
        press(r.pid, "OK");
        await sleep(8000);
        say("16: then the windows:", windows().filter((w) => w.pid === r.pid).map((w) => `"${w.title ?? ""}" ${w.bounds.Width}x${w.bounds.Height}`).join(" | ") || "!! none", shot("16-refused-then"));
      }
    } finally {
      sh("/bin/chmod", "-N", APPS);
    }
    await prepare("16 from Settings", { data: "bot" });
    const f = await asked("16-question-settings", "Move Clawtrate to Applications?");
    if (f.text) press(f.pid, "Not now");
    await sleep(9000);
    await settings(f.pid, "16");
    const { seen } = await watched(f.pid, "16-settings", { label: "Move to Applications" });
    say("16: from Settings, a small window:", seen.length ? "!! came" : "none, ok");
  },
  /** 17: opened again from Downloads soon after Command-Q while it copied, and after an ordinary quit. */
  async 17() {
    const again = async (name) => {
      const from = Date.now();
      for (let tries = 1; tries <= 8; tries++) {
        const said = ran("/usr/bin/open", [DOWN], { env: PLAIN_ENV() });
        for (let i = 0; i < 12 && !mains().length; i++) await sleep(250);
        if (mains().length) return say(`${name}: opened at try ${tries}, ${((Date.now() - from) / 1000).toFixed(1)} s after the first`, tries > 1 ? "!! not at once" : "ok", "|", mains()[0].at);
        const left = ran("/bin/sh", ["-c", "/sbin/mount | grep -i transloc | sed 's/(.*//' ; /bin/ps -axo pid,etime,command | grep -E 'ditto|codesign' | grep -v grep"]).text.split("\n").join(" ; ");
        say(`${name}: try ${tries} failed:`, said.text.replace(/\s+/g, " ").slice(0, 160), "| still there:", left || "no mount, no copying");
        await sleep(1000);
      }
      say(`!! ${name}: it didn't open in 8 tries`, shot(`${name}-never`));
    };
    for (let round = 1; round <= 6; round++) {
      const copying = round % 2 === 1;
      const name = `17-${round}-${copying ? "quit-while-copying" : "ordinary-quit"}`;
      await prepare(`17 round ${round}: ${copying ? "Command-Q while it copies" : "an ordinary quit"}`, { there: copying ? "older" : null });
      const { pid, text } = await asked(name, "Move Clawtrate to Applications?");
      if (!text) continue;
      if (copying) {
        const pressed = spawn("/usr/bin/osascript", [join(HERE, "background-update", "window.applescript"), String(pid), "press", "Move", "is"]);
        await sleep(1700);
        ran("/usr/bin/osascript", ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`, "-e", 'tell application "System Events" to keystroke "q" using command down']);
        for (let i = 0; i < 80 && mains().length; i++) await sleep(100);
        pressed.kill();
      } else {
        press(pid, "Not now");
        await sleep(6000);
        await quitByMenu(pid);
      }
      if (mains().length) {
        say(`${name}: it still runs`);
        continue;
      }
      await sleep(1500);
      await again(name);
    }
  },
};

// ---- the run -----------------------------------------------------------------------------------
say("macOS", sh("/usr/bin/sw_vers", "-productVersion"), "|", sh("/usr/sbin/spctl", "--status"), "|", sh("/usr/bin/csrutil", "status"));
strangers().forEach((each) => known.add(each));
say("windows there before anything:", [...known].join(" | ") || "none");
await prepare("0 does it start from Downloads");
const own = ran("/usr/bin/codesign", ["-d", "-r-", DOWN]);
say("0:", own.text.split("\n").filter((l) => /designated/.test(l)).join(" "));
say("0: signature in Downloads:", sh("/usr/bin/codesign", "--verify", "--deep", "--strict", DOWN) || "ok");
let starts = false;
for (const each of ["00c3", "00e3", "0083"]) {
  MARK = each;
  await quit();
  download();
  try {
    const pid = await open(DOWN, `0-mark-${each}`);
    await sleep(3000);
    starts = mains().some((m) => m.pid === pid && m.at.includes("/AppTranslocation/"));
    say(`0: with the mark ${each}`, starts ? "it runs from the hidden place" : `it runs from ${mains()[0]?.at ?? "nowhere"}`);
    if (starts) break;
  } catch (error) {
    say(String(error));
  }
}
if (!starts) {
  say("!! It doesn't start from the hidden place, so nothing here can be shown.");
  process.exit(1);
}
let failed = 0;
for (const name of only ? only.split(",") : ["1", "1b", "2", "4", "3", "5", "6", "10", "12", "11", "7", "8", "14", "15", "13"]) {
  try {
    await steps[name]();
  } catch (error) {
    failed += 1;
    say(`!! step ${name} stopped:`, String(error?.stack ?? error).slice(0, 500), shot(`${name}-stopped`));
  }
}
await quit();
for (const [name, each] of Object.entries(prints)) {
  if (name === "dragged" || !prints.dragged) continue;
  const [one, two] = [new Set(prints.dragged.files.split("\n")), new Set(each.files.split("\n"))];
  const differs = [...one].filter((l) => !two.has(l)).concat([...two].filter((l) => !one.has(l)));
  const marks = [...new Set([...Object.keys(prints.dragged.kinds), ...Object.keys(each.kinds)])].filter((k) => prints.dragged.kinds[k] !== each.kinds[k]);
  say(`${name} against the dragged one:`, differs.length ? `!! ${differs.length} lines differ: ${differs.slice(0, 4).join(" ; ")}` : "every file the same, ok", "| marks that differ:", marks.map((k) => `${k} ${prints.dragged.kinds[k] ?? 0} → ${each.kinds[k] ?? 0}`).join(", ") || "none");
}
say(`the end; ${failed} steps stopped early, ${lines.filter((l) => l.includes("!!")).length} lines to look at`);
process.exit(0);
