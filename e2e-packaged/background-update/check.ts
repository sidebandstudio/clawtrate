// The background update check (docs/development/releases.md, "Check an update beside a background
// engine"). Run only on a disposable Mac, such as a GitHub-hosted runner: it installs a released
// engine as this user's launchd service in `~/.clawtrate-engine`, opens a released app on the
// person's own data folder, and lets that app replace itself.
//
//   node e2e-packaged/background-update/check.ts --app /Applications/Clawtrate.app
//     --from <version> --to <version> --round first|let-in|rehearse --out <dir>
//
// `first`: the app connects by itself to the engine that runs on this Mac, as its first device.
// `let-in`: that connection is then ended, the app asks to connect again, and a second device says
// yes to it. In both, a bot and a chat with words are made, the app updates itself through its own
// Update button, and check.ts looks for everything `problems` (verdict.ts) names: the same device,
// bot and chat, no question on the screen, the window open, one app, and an engine that never
// stopped. An app that updates with one press takes that engine along, which then has to come back
// as itself on the new version. `rehearse` does the update and the presses alone, and never passes:
// its app isn't connected to that engine, which never stops.
//
// It writes <out>/result.json, and <out>/details when a round failed at something it checked.
// It exits 1 only for `failed`.

import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import {
  askStatus,
  BOT_NAME,
  CHAT_TITLE,
  chatChanges,
  makeChat,
  openSession,
  otherDevices,
  pairSecond,
  REPLY,
  SAID,
  sayYes,
  waitingOn,
  type Session,
} from "./engine.ts";
import {
  appProcesses,
  appWindow,
  asksWhere,
  AUTOMATED,
  failedIn,
  mainProcesses,
  notChecked,
  ownEngines,
  panelIn,
  problems,
  questionsIn,
  readScreen,
  REHEARSED,
  showed,
  shows,
  SKIP,
  systemQuestions,
  towardOffer,
  welcomeIn,
  type Element,
  type EngineIs,
  type Round,
  type RoundResult,
  type SystemWindow,
} from "./verdict.ts";

if (
  process.platform !== "darwin" ||
  process.arch !== "arm64" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted"
) {
  console.error("This check requires a GitHub-hosted Apple silicon Mac.");
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    app: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    round: { type: "string" },
    out: { type: "string" },
  },
});
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const { app = "", from = "", to = "", out = "" } = values;
if (!app || !out || !VERSION.test(from) || !VERSION.test(to)) {
  throw new Error("--app, --from and --to (versions), --round and --out are required");
}
if (values.round !== "first" && values.round !== "let-in" && values.round !== "rehearse") {
  throw new Error("--round is first, let-in or rehearse");
}
const round: Round = values.round;
const rehearsal = round === "rehearse";

const HOME = join(homedir(), ".clawtrate-engine");
const PROGRAM = join(HOME, "program");
const BIN = join(homedir(), ".local", "bin", "clawtrate-engine");
const LABEL = `gui/${userInfo().uid}/dev.clawtrate.engine`;
const DATA = join(homedir(), "Library", "Application Support", "Clawtrate");
const DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

const run = promisify(execFile);
const details = join(out, "details");
mkdirSync(details, { recursive: true });
const result: RoundResult & Record<string, unknown> = {
  from,
  to,
  round,
  system: execFileSync("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(),
  startedAt: new Date().toISOString(),
};
const save = () => writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2) + "\n");
const log = (line: string) => console.log(`[${new Date().toISOString()}] ${line}`);

/** A stop with nothing checked: said on its own, with no details beside it. */
class Unchecked extends Error {}

/** `last`: what to say of the wait's end, beside what it waited for. */
async function until<T>(
  what: string,
  ms: number,
  probe: () => Promise<T | null> | T | null,
  last?: () => string,
) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    const left = deadline - Date.now();
    if (left <= 0) {
      const end = last === undefined ? "" : `; at the end ${last()}`;
      throw new Error(`timed out waiting for ${what} (${ms / 1000} s)${end}`);
    }
    await sleep(Math.min(500, left));
  }
}

// The engine, from its release, as this user's service.

async function installEngine(): Promise<void> {
  if (existsSync(HOME)) throw new Error("an engine is already installed here");
  const base = `https://github.com/sidebandstudio/clawtrate/releases/download/v${from}`;
  const name = `clawtrate-engine-${from}-darwin-arm64`;
  const work = mkdtempSync(join(tmpdir(), "background-update-"));
  const fetched = async (file: string) => {
    const response = await fetch(`${base}/${file}`, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`${file} of v${from}: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const archive = await fetched(`${name}.tar.gz`);
  const sums = (await fetched("engine-SHA256SUMS")).toString("utf8");
  const sum = createHash("sha256").update(archive).digest("hex");
  if (!sums.split("\n").some((line) => line.trim() === `${sum}  ${name}.tar.gz`)) {
    throw new Error(`${name}.tar.gz is not the one engine-SHA256SUMS names`);
  }
  writeFileSync(join(work, "engine.tar.gz"), archive);
  execFileSync("/usr/bin/tar", ["-xzf", join(work, "engine.tar.gz"), "-C", work]);
  mkdirSync(PROGRAM, { recursive: true });
  renameSync(join(work, name), join(PROGRAM, from));
  symlinkSync(from, join(PROGRAM, "current"));
  mkdirSync(join(homedir(), ".local", "bin"), { recursive: true });
  rmSync(BIN, { force: true });
  symlinkSync(join(PROGRAM, "current", "bin", "clawtrate-engine"), BIN);
  // The stand-in agent, first on the service's path: the only `codex` its engine finds.
  const bin = join(work, "bin");
  mkdirSync(bin);
  const standIn = join(import.meta.dirname, "stand-in-codex.mjs");
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${standIn}" "$@"\n`);
  chmodSync(join(bin, "codex"), 0o755);
  const installed = spawnSync(BIN, ["service", "install"], {
    encoding: "utf8",
    timeout: 180_000,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? DEFAULT_PATH}` },
  });
  writeFileSync(join(details, "service.txt"), `${installed.stdout}${installed.stderr}`);
  if (installed.status !== 0) throw new Error("the engine's service did not install");
  await until("the engine to run", 120_000, () => askStatus(HOME));
}

/** The service's process as launchd has it, and what the engine says of itself. */
async function engineIs(): Promise<EngineIs | null> {
  const status = await askStatus(HOME);
  if (status === null) return null;
  const printed = spawnSync("/bin/launchctl", ["print", LABEL], { encoding: "utf8" }).stdout;
  const pid = /^\s*pid = (\d+)$/m.exec(printed)?.[1];
  const { start, engineId, version } = status;
  return { pid: pid === undefined ? null : Number(pid), start, engineId, version };
}

/** A code made on this Mac; `sudo`: by its administrator, whose code never waits for a yes. */
function code(sudo: boolean): { code: string; port: number } {
  const args = ["pair", "--here", "--json", "--home", HOME];
  const [file, all] = sudo ? ["/usr/bin/sudo", ["-n", BIN, ...args]] : [BIN, args];
  const made = spawnSync(file as string, all as string[], { encoding: "utf8", timeout: 60_000 });
  if (made.status !== 0) {
    throw new Error(`${sudo ? "sudo " : ""}clawtrate-engine pair --here made no code`);
  }
  return JSON.parse(made.stdout) as { code: string; port: number };
}

// The app, as a person opens it.

const processes = () =>
  appProcesses(
    execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,command="], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    }),
    app,
  );
const mainPid = () => mainProcesses(processes(), app)[0]?.pid ?? null;
const appVersion = () =>
  execFileSync(
    "/usr/libexec/PlistBuddy",
    ["-c", "Print :CFBundleShortVersionString", join(app, "Contents", "Info.plist")],
    { encoding: "utf8" },
  ).trim();

/** Only what a person's own session has: the job's own variables would reach the app. */
function openApp(): void {
  for (const name of AUTOMATED) {
    const set = spawnSync("/bin/launchctl", ["getenv", name], { encoding: "utf8" }).stdout.trim();
    if (set !== "") throw new Error(`${name} is set for every app on this Mac`);
  }
  if (existsSync(DATA)) throw new Error("Clawtrate already has a data folder here");
  const { username, homedir: home, shell } = userInfo();
  const opened = spawnSync(
    "/usr/bin/open",
    [
      ...["-n", "-a", app, "--stdout", join(details, "app-stdout.txt")],
      ...["--stderr", join(details, "app-stderr.txt")],
      // Its page's elements, for System Events; an ordinary launch in every other way.
      ...["--args", "--force-renderer-accessibility"],
    ],
    {
      encoding: "utf8",
      timeout: 60_000,
      env: {
        HOME: home,
        USER: username,
        LOGNAME: username,
        SHELL: shell ?? "/bin/zsh",
        TMPDIR: tmpdir(),
        LANG: "en_US.UTF-8",
        PATH: DEFAULT_PATH,
      },
    },
  );
  if (opened.status !== 0) throw new Error("the app did not open");
}

/** The windows on the screen now, by the window server: nothing in the app is touched. */
async function windows(): Promise<SystemWindow[]> {
  const script = join(import.meta.dirname, "..", "first-run", "window-server.js");
  for (let tries = 1; ; tries += 1) {
    try {
      const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", script], {
        timeout: 15_000,
      });
      return JSON.parse(stdout) as SystemWindow[];
    } catch {
      if (tries === 3) throw new Error("the list of windows on the screen couldn't be read");
      await sleep(1_000);
    }
  }
}

async function windowScript(pid: number, ...args: string[]): Promise<string> {
  const script = join(import.meta.dirname, "window.applescript");
  const { stdout } = await run("/usr/bin/osascript", [script, String(pid), ...args], {
    timeout: 90_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.replace(/\n$/, "");
}

let reads = 0;
/** What the window shows, or null when it can't be read now. */
async function screen(pid: number, name: string): Promise<Element[] | null> {
  try {
    const text = await windowScript(pid, "read");
    writeFileSync(join(details, `screen-${String(++reads).padStart(3, "0")}-${name}.txt`), text);
    const read = readScreen(text);
    return read.some(({ role }) => role === "AXWebArea") ? read : null;
  } catch (error) {
    writeFileSync(join(details, `screen-error-${name}.txt`), String(error));
    return null;
  }
}

/** Waits for the window to show what `find` finds, and says what it showed when it didn't. */
function onScreen<T>(
  pid: number,
  what: string,
  ms: number,
  find: (read: Element[]) => Promise<T | null> | T | null,
) {
  let read: Element[] | null = null;
  const look = async () => {
    read = await screen(pid, "wait");
    return read === null ? null : find(read);
  };
  return until(what, ms, look, () => showed(read));
}

/** Whether there was a button of that name to press. */
const pressed = async (pid: number, label: string, match: "is" | "starts" = "is") =>
  (await windowScript(pid, "press", label, match).catch(() => "none")) === "ok";

/**
 * Presses the button of that name, once it is there; `opener`: the button that shows it. An app that
 * quits was pressed: it may be gone before System Events hears back.
 */
async function press(pid: number, label: string, opener?: string): Promise<void> {
  await until(`the "${label}" button`, 120_000, async () => {
    if (await pressed(pid, label)) return true;
    if (!processes().some((process) => process.pid === pid)) return true;
    if (opener !== undefined) await pressed(pid, opener);
    return null;
  });
  log(`pressed "${label}"`);
}

/** Opens the bot's chat, unless its words are shown already. */
async function openChat(pid: number): Promise<{ bot: boolean; chat: boolean }> {
  const words = (read: Element[]) => shows(read, SAID) && shows(read, REPLY);
  let bot = false;
  const look = async () => {
    const read = (await screen(pid, "chat")) ?? [];
    bot ||= read.some(({ text }) => text === BOT_NAME || text.startsWith(`${BOT_NAME},`));
    return words(read);
  };
  // Each press only where the one before didn't show the words. A name can have a state after it.
  for (const step of [
    null,
    [CHAT_TITLE, "starts"],
    [BOT_NAME, "is"],
    [`${BOT_NAME},`, "starts"],
    [`${BOT_NAME}'s chats`, "is"],
    [CHAT_TITLE, "starts"],
  ] as const) {
    if (step !== null) {
      if (!(await pressed(pid, step[0], step[1]))) continue;
      await sleep(2_000);
    }
    if (await look()) return { bot, chat: true };
  }
  return { bot, chat: false };
}

// The app's connection to the engine.

const notes = () => {
  try {
    return readdirSync(join(DATA, "this-mac")).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
};

/** Waits for the app to be the engine's first device, or to ask what only an app without it asks. */
async function appConnects(pid: number): Promise<void> {
  const connected = await until("the app's connection", 90_000, async () => {
    if ((await askStatus(HOME))?.devices === 1) return "yes";
    const read = await screen(pid, "connect");
    return read !== null && asksWhere(read) ? "no" : null;
  }).catch(() => "no");
  if (connected === "yes") return;
  if (notes().length === 0) throw new Unchecked(notChecked(round, from));
  throw new Error("the app didn't connect to this Mac's engine");
}

/** The app's one device, connected. */
const appDevice = (second: { id: string; session: Session }, not?: string) =>
  until("the app's device to be connected", 60_000, async () => {
    const devices = await otherDevices(second.session, second.id);
    const [device] = devices;
    return devices.length === 1 && device!.connected && device!.id !== not ? device!.id : null;
  });

/** Ends the app's connection, has it ask to connect again, and says yes on the second device. */
async function letIn(
  pid: number,
  second: { id: string; session: Session },
  device: string,
): Promise<string> {
  await second.session.call("device.revoke", { deviceId: device });
  await onScreen(pid, "the app to offer Connect again", 60_000, (read) =>
    read.some(({ text }) => text === "Connect again") ? true : null,
  );
  await press(pid, "Connect again");
  const waits = await until("the app to ask", 60_000, async () => {
    if (waitingOn(second.session).length > 0) return "waits";
    const devices = await otherDevices(second.session, second.id);
    return devices.length > 0 ? "connected" : null;
  });
  if (waits === "connected") throw new Unchecked(notChecked("let-in", from));
  await onScreen(pid, "the app to say it waits for a yes", 60_000, (read) =>
    shows(read, "Waiting for your yes on another device.") ? true : null,
  );
  await sayYes(second.session, 30_000);
  log("the second device said yes");
  return appDevice(second, device);
}

// The update, through the app's own Update button.

const codesign = (...args: string[]) => {
  const ran = spawnSync("/usr/bin/codesign", args, { encoding: "utf8" });
  return { ok: ran.status === 0, text: `${ran.stdout}${ran.stderr}` };
};
const codeOf = (target: string) =>
  /^CDHash=([0-9a-f]+)$/m.exec(codesign("-dvvv", target).text)?.[1] ?? null;

/** Opens the panel of an app that updates with one press, once it offers all that should go. */
const openPanel = (pid: number, opener: string) =>
  onScreen(pid, "the panel to offer the update", 300_000, async (read) => {
    const panel = panelIn(read);
    if (panel === null) {
      await pressed(pid, opener);
      return null;
    }
    if (panel.version !== to) {
      throw new Unchecked(
        `The app was offered v${panel.version}, not v${to}. Nothing was checked.`,
      );
    }
    // The engine is looked up on its own, and can come a moment after the app.
    return panel.engine || rehearsal ? panel : null;
  });

/**
 * Waits for the app to quit. With one press, the engine's update and the download come first, and
 * the wait ends at once when the app says that it couldn't update.
 */
const quits = (pid: number, onePress: boolean) =>
  until("the app from before to quit", onePress ? 1_200_000 : 180_000, async () => {
    if (!processes().some((process) => process.pid === pid)) return true;
    if (!onePress) return null;
    const read = await screen(pid, "update");
    if (read !== null && failedIn(read)) throw new Error("the app said that it couldn't update");
    return null;
  });

async function update(pid: number) {
  const offered = (step: "download" | "restart", what: string, ms: number) =>
    onScreen(pid, what, ms, async (read) => {
      const offer = towardOffer(read, round);
      if (offer === null) return null;
      if (offer === "no bots") throw new Error("the app showed its welcome page, not its bots");
      if (offer === "skip") {
        if (await pressed(pid, SKIP)) log(`pressed "${SKIP}"`);
        return null;
      }
      if (offer.step === "panel") return offer;
      if (offer.version !== to) {
        throw new Unchecked(
          `The app was offered v${offer.version}, not v${to}. Nothing was checked.`,
        );
      }
      return offer.step === step || offer.step === "restart" ? offer : null;
    });
  const first = await offered("download", "the app to offer the update", 300_000);
  let label = "Restart";
  let opener: string | undefined;
  if (first.step === "panel") {
    label = (await openPanel(pid, first.name)).press;
    log(`offered v${to}, with one press`);
  } else {
    log(`offered v${first.version}`);
    if (first.step === "download") {
      await press(pid, "Download", first.name);
    }
    opener = (await offered("restart", "the download and its check", 600_000)).name;
  }
  const requirement = /designated => (.+)/.exec(codesign("-d", "-r-", app).text)?.[1];
  const before = processes().map((process) => process.pid);
  const windowBefore = appWindow(await windows(), pid);
  await press(pid, label, opener);
  await quits(pid, first.step === "panel");
  await until("the new version to be installed", 180_000, () => {
    try {
      return appVersion() === from ? null : true;
    } catch {
      return null;
    }
  });
  const reopened = await until("the app to open again", 120_000, mainPid);
  log(`the app opened again as v${appVersion()}`);
  const engineTo = first.step === "panel" && !rehearsal ? to : null;
  return { requirement, before, windowBefore, reopened, engineTo };
}

async function main(): Promise<{ verdict: "passed" | "failed" | "rehearsed"; why: string }> {
  await installEngine();
  // Making a code turns sharing on. Nobody uses this one.
  code(false);
  log(`v${from}'s engine runs in the background`);

  openApp();
  const pid = await until("the app's process", 60_000, mainPid);
  await until("the app's window", 90_000, async () =>
    appWindow(await windows(), pid) ? true : null,
  );
  log(`v${from}'s app is open`);
  if (!rehearsal) await appConnects(pid);

  // The second device: it makes the bot and the chat, and reads the engine's record throughout.
  const made = code(true);
  let second = await pairSecond(made.port, made.code);
  let device = rehearsal ? "" : await appDevice(second);
  if (!rehearsal) log("the app is connected to the engine");
  const chat = await makeChat(second.session);
  log("the second device made a bot and a chat with words in it");
  // With no bot yet, the app may stand on its welcome page. The bot takes that away.
  if (!rehearsal) {
    await onScreen(pid, "the app to show the bot", 60_000, (read) =>
      !welcomeIn(read) && shows(read, BOT_NAME) ? true : null,
    );
  }
  if (round === "let-in") device = await letIn(pid, second, device);
  if (!rehearsal) {
    if (ownEngines(processes()).length > 0) throw new Error("the app started an engine of its own");
    const shown = await openChat(pid);
    if (!shown.chat) throw new Error("the chat's words weren't in the app's window");
    log("the app shows the bot and the chat");
  }
  const engineBefore = await engineIs();
  if (engineBefore === null) throw new Error("the engine didn't answer before the update");

  const { requirement, before, windowBefore, reopened, engineTo } = await update(pid);

  // The window first, by the window server, before anything reads or presses the app.
  const windowAfter = await until("the app's window", 60_000, async () =>
    appWindow(await windows(), reopened) ? true : null,
  ).catch(() => false);
  await sleep(10_000);
  const asked = systemQuestions(await windows());

  // The updater opened it with no arguments: its page's elements have to be asked for.
  await windowScript(reopened, "reveal").catch(() => "");
  // A cover while the bots load is no question: only one that stays. A rehearsal's app has no bots:
  // its welcome page is back, and has to go with a press, as before the update.
  let read: Element[] | null = null;
  await until("the app's window to settle", 120_000, async () => {
    read = (await screen(reopened, "after")) ?? read;
    if (read === null) return null;
    if (rehearsal && welcomeIn(read)) {
      if (await pressed(reopened, SKIP)) log(`pressed "${SKIP}" after the update`);
      return null;
    }
    const settled = questionsIn(read, !rehearsal).length === 0;
    return settled && shows(read, rehearsal ? "Settings" : BOT_NAME) ? true : null;
  }).catch(() => {});
  asked.push(...systemQuestions(await windows()));
  const questions = new Set([...asked, ...(read === null ? [] : questionsIn(read, !rehearsal))]);
  if (engineTo !== null) {
    // The engine restarted, which ended the second device's connection.
    const { port } = await until("the engine after its update", 60_000, () => askStatus(HOME));
    second = { ...second, session: await openSession(port, { credential: second.token }) };
  }
  const shown = rehearsal ? null : await openChat(reopened);
  if (!rehearsal) await appDevice(second).catch(() => "");
  const devicesAfter = await otherDevices(second.session, second.id);

  const running = codeOf(String(reopened));
  const now = processes();
  const mains = mainProcesses(now, app);
  const seen = {
    to,
    installed: appVersion(),
    signature:
      !!requirement && codesign("--verify", "--deep", "--strict", `-R=${requirement}`, app).ok,
    runsInstalled: running !== null && running === codeOf(app),
    windowBefore,
    windowAfter,
    mains: mains.length,
    leftOver: now.filter((process) => before.includes(process.pid)).length,
    stayedOpen: mains.some((process) => process.pid === reopened),
    engineBefore,
    engineAfter: await until("the engine", 15_000, engineIs).catch(() => null),
    engineTo,
    readable: read !== null,
    questions: [...questions],
    chatChanges: await chatChanges(second.session, chat),
    joined:
      shown === null
        ? null
        : {
            device,
            devicesAfter,
            ownEngines: ownEngines(now).length,
            botShown: shown.bot,
            chatShown: shown.chat,
          },
  };
  second.session.close();
  writeFileSync(join(details, "seen.json"), JSON.stringify(seen, null, 2) + "\n");
  const wrong = problems(seen);
  if (wrong.length > 0) return { verdict: "failed", why: `${wrong.join("; ")}.` };
  if (rehearsal) return { verdict: "rehearsed", why: REHEARSED };
  return {
    verdict: "passed",
    why: `The app updated itself${engineTo === null ? "" : " and its engine"} from v${from} to v${to} and came back on the same engine, with the same bot and chat and no question.`,
  };
}

const ended = await main().catch((error: unknown) => {
  if (!(error instanceof Unchecked)) {
    return { verdict: "failed" as const, why: `${(error as Error).message}.` };
  }
  result.checked = false;
  return { verdict: "failed" as const, why: error.message };
});
// Only what this check opened; the Mac and its service are discarded with the job.
for (const { pid } of processes()) spawnSync("/bin/kill", [String(pid)]);
Object.assign(result, ended, { finishedAt: new Date().toISOString() });
if (ended.verdict !== "failed" || result.checked === false) {
  rmSync(details, { recursive: true, force: true });
}
save();
if (ended.verdict === "failed") console.log(`::error::${ended.why}`);
if (ended.verdict === "rehearsed") console.log(`::notice::${ended.why}`);
log(`${ended.verdict}: ${ended.why}`);
process.exit(ended.verdict === "failed" ? 1 : 0);
