import { execFile, execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { INSTALL_OPENCLAW_VERSION } from "../../packages/core/src/setup.ts";
import { appEnv } from "../desktop-driver.ts";
import { computerLinkIdle } from "./computer.ts";
import { RESULT_RESERVE_MS, WALK_BUDGET_MS } from "./patience.ts";
import {
  assertPublic,
  publicResult,
  type Outcome,
  type RawPicture,
  type RawResult,
  type RawStep,
  type Wait,
  withholdResult,
} from "./public-result.ts";
import { pictureDecision } from "./screens.ts";
import { observeMac } from "./system-observation.ts";
import { ENGINE_STEPS, forbiddenKind, type Element, type Step } from "./verdict.ts";

// `out` is uploaded and gets only the sanitized result, the pictures of recognised screens and
// the settings-read log. `raw` stays on the runner: the app's own output, the system
// observations, every other picture and every error's own words.
const [app = "", out = "", raw = ""] = process.argv.slice(2).map((path) => resolve(path));
const event = process.env.GITHUB_EVENT_NAME;
const temp = process.env.RUNNER_TEMP;
const inside = (child: string, parent: string) => !relative(parent, child).startsWith("..");
if (
  process.platform !== "darwin" ||
  process.arch !== "arm64" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  !["pull_request", "push", "workflow_dispatch"].includes(event ?? "") ||
  !temp ||
  !app ||
  !out ||
  !raw ||
  !inside(out, temp) ||
  !inside(raw, temp) ||
  inside(raw, out) ||
  inside(out, raw)
) {
  console.error("This check requires a GitHub-hosted Apple silicon Mac.");
  process.exit(1);
}
const mode =
  event === "pull_request" ? "pull-request" : event === "push" ? "push" : ("release" as const);

const home = userInfo().homedir;
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const appOutput = join(raw, "app-output.txt");
const run = promisify(execFile);

mkdirSync(out, { recursive: true });
mkdirSync(raw, { recursive: true });

/** An error's own words, kept on the runner. */
function privately(label: string, error: unknown) {
  try {
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    appendFileSync(join(raw, "driver-errors.txt"), `${label}: ${text}\n`);
  } catch {
    // Nothing more can be kept.
  }
}

for (const kind of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(kind, (error: unknown) => {
    privately(kind, error);
    console.log("first-run: the check stopped on an unexpected error");
    try {
      withholdResult(out, raw);
      child?.kill("SIGKILL");
    } finally {
      process.exit(1);
    }
  });
}

/** A stop the check explains with a fixed outcome. Its message stays on the runner. */
class Stop extends Error {
  readonly outcome: Outcome;
  readonly detail: Pick<RawStep, "waitingFor" | "lastHeading" | "count" | "forbidden">;
  constructor(outcome: Outcome, message: string, detail: Stop["detail"] = {}) {
    super(message);
    this.outcome = outcome;
    this.detail = detail;
  }
}

const stepResults: RawStep[] = ENGINE_STEPS.map((step) => ({
  step,
  status: "not-reached",
  seconds: 0,
  outcome: null,
  screenshot: null,
}));
const pictures: RawPicture[] = [];
const accessibility: { rereads: number; recovered: number; lostRead: string | null } = {
  rereads: 0,
  recovered: 0,
  lostRead: null,
};
const start = performance.now();
const journey: RawResult["journey"] = {
  installFinishedAt: null,
  workspaceAt: null,
  replyAt: null,
  changedSinceLookAt: null,
  cards: [],
};
// Keep the existing result fields for readers of older reports.
const gatewayVersion = {
  reported: null,
  expected: mode === "release" ? null : INSTALL_OPENCLAW_VERSION,
};
const scopes = { inspected: false, seen: [] };
let active = stepResults[0]!;
let latest: Element[] = [];
let child: ChildProcess | undefined;
let launchError: Error | undefined;
let developerTools: { activeDirectory: boolean; git: string; otherGits: number } | undefined;
let systemPromptVisible = false;
let connectedAt: number | undefined;
/** The last moment the walk starts anything: the rest of its budget writes the result. */
const walkEnds = start + WALK_BUDGET_MS - RESULT_RESERVE_MS;
const system = observeMac(raw, () => walkEnds);

const now = () => performance.now() - start;
const seconds = (duration: number) => Math.round(duration / 100) / 10;
const show = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Whether the app process the check started is still running. */
function appAlive() {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return false;
  try {
    process.kill(child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

type WindowAction = "read" | "focus" | "bounds";

function osascript(mode: WindowAction) {
  return run(
    "/usr/bin/osascript",
    [join(import.meta.dirname, "window.applescript"), String(child!.pid), mode],
    { timeout: 12_000 },
  ).then(({ stdout }) => stdout.trimEnd());
}

async function ax(mode: WindowAction): Promise<string> {
  if (launchError) throw new Stop("app-did-not-start", launchError.message);
  if (!child?.pid) return "";
  if (mode !== "read" && !appAlive()) throw new Stop("app-stopped", "Clawtrate quit.");
  try {
    return await osascript(mode);
  } catch (error) {
    if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit during a read.");
    // A read that System Events didn't answer gets one more try while the app is still
    // running. Focus and bounds are requested once.
    if (mode !== "read") throw new Stop("action-failed", `Could not ${mode}. ${show(error)}`);
    accessibility.rereads += 1;
    await sleep(1000);
    if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit before the second read.");
    try {
      const text = await osascript(mode);
      accessibility.recovered += 1;
      return text;
    } catch (again) {
      if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit during a read.");
      accessibility.lostRead = "window-read";
      throw new Stop("lost-view-of-app", `Two reads of the window failed. ${show(again)}`);
    }
  }
}

const parse = (snapshot: string): Element[] =>
  snapshot.split("\n").flatMap((line) => {
    const tab = line.indexOf("\t");
    if (tab < 0) return [];
    return [{ role: line.slice(0, tab), text: line.slice(tab + 1).trim() }];
  });
const buttons = () =>
  latest.filter(({ role }) => ["AXButton", "AXLink", "AXMenuItem"].includes(role));
const hasButton = (name: string) => buttons().some(({ text }) => text === name);
const hasText = (pattern: RegExp) => latest.some(({ text }) => pattern.test(text));
const heading = () =>
  latest.findLast(({ role, text }) => role === "AXHeading" && text && !/^\d+$/.test(text))?.text ??
  null;

function refuseForbidden(elements: Element[]) {
  const element = elements.find((item) => forbiddenKind(item) !== null);
  if (!element) return;
  systemPromptVisible =
    element.role === "AXSystemDialog" || element.role === "SystemPermissionWindow";
  if (systemPromptVisible) system.notePrompt(element.text);
  throw new Stop("forbidden-screen", element.text, { forbidden: forbiddenKind(element) });
}

async function sample(atStep = false) {
  try {
    return await system.sample(child?.pid, atStep ? (active.step as Step) : undefined);
  } catch (error) {
    throw new Stop("system-observation-failed", show(error));
  }
}

async function readWindow() {
  // Every wait of the walk reads the window: none of them runs past the walk's own deadline.
  if (performance.now() >= walkEnds) {
    throw new Stop("walk-out-of-time", "The walk used its whole budget.");
  }
  const [snapshot, systemWindows] = await Promise.all([ax("read"), sample()]);
  latest = parse(snapshot);
  const at = seconds(now());
  if (hasText(/this changed since you looked/i)) journey.changedSinceLookAt ??= at;
  if (
    accountPicker() ||
    latest.some(({ role, text }) => role === "AXLandmarkNavigation" && text === "Bots")
  ) {
    journey.workspaceAt ??= at;
  }
  refuseForbidden([...systemWindows, ...latest]);
  if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit before the check finished.");
}

async function waitFor(wait: Wait, ready: () => boolean | Promise<boolean>, seconds = 30) {
  const until = performance.now() + seconds * 1000;
  do {
    await readWindow();
    if (await ready()) return;
    if (hasText(/^Clawtrate couldn't tell what is on this computer$/)) {
      throw new Stop("setup-could-not-tell", "Setup couldn't tell what is on this computer.", {
        waitingFor: wait,
      });
    }
    if (latest.some(({ text }) => text.includes("This gateway keeps the sign-in for its own bot")))
      throw new Stop("gateway-keeps-account", "The gateway keeps its own sign-in.", {
        waitingFor: wait,
      });
    if (
      hasText(
        /^(?:This account can['’]t run a model here|Clawtrate couldn['’]t check this account)\./i,
      )
    ) {
      throw new Stop("account-check-failed", "The account check failed.", { waitingFor: wait });
    }
    if (latest.some(({ role, text }) => role === "AXButton" && text === "Try again")) {
      throw new Stop("offers-try-again", "The app offers Try again.", {
        waitingFor: wait,
        lastHeading: heading(),
      });
    }
    await sleep(600);
  } while (performance.now() < until);
  throw new Stop("screen-did-not-appear", `${wait} did not appear.`, {
    waitingFor: wait,
    lastHeading: heading(),
  });
}

/**
 * The window and the system's own windows, read once, or null if either read failed. The system
 * sample gets one try here: a picture is never judged by a moment the sampler could not see whole.
 */
async function readElements(): Promise<Element[] | null> {
  try {
    const [snapshot, systemWindows] = await Promise.all([
      ax("read"),
      system.forPicture(child?.pid),
    ]);
    return [...systemWindows, ...parse(snapshot)];
  } catch {
    return null;
  }
}

async function windowBounds() {
  const bounds = await ax("bounds").catch(() => "");
  return /^-?\d+,-?\d+,\d+,\d+$/.test(bounds) ? bounds : null;
}

/**
 * Captures the app's window. The picture goes to the upload folder only if the window was a
 * recognised screen just before and just after it; otherwise it stays on the runner.
 */
async function capture(file: string): Promise<boolean> {
  const staged = join(raw, file);
  let before: Element[] | null = null;
  let after: Element[] | null = null;
  let bounds: string | null = null;
  try {
    before = await readElements();
    bounds = await windowBounds();
    // Without the window's rectangle macOS would take the whole display: still kept, privately.
    await run("/usr/sbin/screencapture", ["-x", ...(bounds ? ["-R", bounds] : []), staged], {
      timeout: 10_000,
    });
    after = await readElements();
  } catch (error) {
    privately(`capture ${file}`, error);
  }
  if (!existsSync(staged)) {
    pictures.push({ file, screen: null, withheld: "capture-failed" });
    return false;
  }
  const decision = pictureDecision(before, after, bounds !== null);
  if (decision.withheld === null) renameSync(staged, join(out, file));
  pictures.push({ file, ...decision });
  return decision.withheld === null;
}

function fail(error: unknown) {
  active.status = "failed";
  active.message = show(error);
  privately(`step ${active.step}`, error);
  if (error instanceof Stop) {
    active.outcome = error.outcome;
    Object.assign(active, error.detail);
  } else {
    active.outcome = "unexpected-error";
  }
}

async function step(index: number, action: () => Promise<Outcome>) {
  active = stepResults[index]!;
  const began = performance.now();
  const file = `0${index + 1}-${active.step}.png`;
  try {
    active.outcome = await action();
    active.status = "passed";
  } catch (error) {
    fail(error);
  }
  active.seconds = seconds(performance.now() - began);
  try {
    refuseForbidden(await sample(true));
  } catch (error) {
    if (systemPromptVisible || active.status === "passed") fail(error);
  }
  await capture(file);
  active.screenshot = file;
  // The Actions log is public too: it gets the same fixed words as the result.
  console.log(`${active.step} ${active.status} (${active.seconds}s) ${active.outcome}`);
  if (active.status === "failed") throw new Error(active.message ?? "");
}

function noDeveloperTools() {
  const env = { PATH: SYSTEM_PATH, LC_ALL: "C" };
  const git = execFileSync("/bin/sh", ["-c", "command -v git || true"], {
    encoding: "utf8",
    env,
  }).trim();
  const selection = spawnSync("/usr/bin/xcode-select", ["--print-path"], {
    encoding: "utf8",
    env,
  });
  const otherGits = ["/opt/homebrew/bin/git", "/usr/local/bin/git"].filter((path) =>
    existsSync(path),
  ).length;
  developerTools = { activeDirectory: !!selection.stdout?.trim(), git, otherGits };
  if (
    selection.error ||
    selection.status === null ||
    selection.status === 0 ||
    !/unable to get active developer directory/i.test(selection.stderr) ||
    existsSync("/Library/Developer/CommandLineTools") ||
    readdirSync("/Applications").some((name) => /^Xcode.*\.app$/.test(name)) ||
    git !== "/usr/bin/git" ||
    otherGits > 0
  ) {
    throw new Stop("developer-tools-present", "The runner has developer tools.");
  }
}

function cleanMac() {
  const dirs = [
    join(home, "Library/LaunchAgents"),
    "/Library/LaunchAgents",
    "/Library/LaunchDaemons",
  ];
  if (readdirSync(home).some((name) => name.startsWith(".openclaw"))) {
    throw new Stop("openclaw-profile-present", "The runner already has an OpenClaw profile.");
  }
  const lookup = execFileSync("/bin/sh", ["-c", "command -v openclaw || true"], {
    encoding: "utf8",
  });
  if (lookup.trim()) throw new Stop("openclaw-on-path", "OpenClaw is already on the PATH.");
  const services = execFileSync("/bin/launchctl", ["list"], { encoding: "utf8" });
  if (
    /openclaw/i.test(services) ||
    dirs.some((dir) => existsSync(dir) && readdirSync(dir).some((name) => /openclaw/i.test(name)))
  ) {
    throw new Stop("openclaw-service-present", "The runner already has an OpenClaw service.");
  }
}

function launch() {
  const scratch = mkdtempSync(join(temp!, "first-run-data-"));
  const data = join(scratch, "Clawtrate App Data");
  mkdirSync(data, { mode: 0o700 });
  const env = appEnv();
  // CI and debugger switches classify an app launch as sandboxed. Drive its
  // production window via the OS, with no debugging port and no setup stand-ins.
  delete env.CI;
  delete env.VITEST;
  delete env.DEVELOPER_DIR;
  delete env.SDKROOT;
  env.PATH = SYSTEM_PATH;
  const log = openSync(appOutput, "wx");
  try {
    child = spawn(
      join(app, "Contents/MacOS/Clawtrate"),
      [`--user-data-dir=${data}`, "--force-renderer-accessibility"],
      { env, stdio: ["ignore", log, log] },
    );
    child.once("error", (error) => (launchError = error));
  } finally {
    closeSync(log);
  }
}

const firstBotWelcome = () => hasText(/^Set up your first bot$/) && hasButton("Get started");
const accountPicker = () => hasText(/^Connect an account$/) && hasButton("Close");

/** Check source builds only. A manual walk may be testing a release from before Link. */
function checkComputerIdle() {
  if (mode === "release") return;
  if (!child?.pid || !computerLinkIdle(app, child.pid))
    throw new Stop(
      "computer-link-not-idle",
      "Could not confirm the computer connection stayed unloaded.",
    );
}

/** The engine's own process: a Node utility process of the app's, started by its main process. */
function engineProcessRuns(): boolean {
  const out = execFileSync("/bin/ps", ["-axww", "-o", "ppid=,command="], { encoding: "utf8" });
  return out
    .split("\n")
    .some(
      (line) =>
        Number(line.trim().split(/\s+/)[0]) === child?.pid &&
        /\s--utility-sub-type=node\.mojom\.NodeService(\s|$)/.test(line),
    );
}

/**
 * On a clean Mac the packaged app opens on its own engine: the bots, or first run's page of what
 * the bots run on or its welcome when there are none, and never the screens of connecting a
 * gateway. The engine runs in a process of its own and said nothing went wrong: it started inside
 * the app, with its record and the login shell's PATH, or the window would not have opened.
 */
async function opensOnEngine(): Promise<Outcome> {
  launch();
  const bots = () =>
    latest.some(({ role, text }) => role === "AXLandmarkNavigation" && text === "Bots");
  const connectScreen = () =>
    hasText(/^(?:Clawtrate didn't find OpenClaw here|Where does OpenClaw run\?)$/);
  await waitFor(
    "engine-workspace",
    () => {
      if (connectScreen())
        throw new Stop("connect-screen-on-engine", "The app opened on a connect screen.", {
          waitingFor: "engine-workspace",
          lastHeading: heading(),
        });
      return (
        bots() || firstBotWelcome() || hasText(/^(?:What your bots run on|Welcome to Clawtrate)$/)
      );
    },
    60,
  );
  await ax("focus");
  const output = readFileSync(appOutput, "utf8");
  if (!engineProcessRuns() || /^\[engine\] /m.test(output))
    throw new Stop("engine-not-running", "The app's engine isn't running.");
  checkComputerIdle();
  connectedAt = performance.now();
  return "opened-on-engine";
}

try {
  await step(0, async () => {
    noDeveloperTools();
    cleanMac();
    await system.confirmAudit();
    return "clean";
  });
  await step(1, opensOnEngine);
} catch {
  // The first failing step keeps its outcome and all later steps stay not reached.
}

let verdict: string;
try {
  let afterConnectionSeconds: number | null = null;
  if (connectedAt !== undefined && !systemPromptVisible && active.status !== "failed") {
    // System prompts can appear late: watch for a minute after connecting, with the app alive.
    const until = connectedAt + 60_000;
    try {
      while (performance.now() < until) {
        if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit during the observation.");
        refuseForbidden(await sample());
        await sleep(1000);
      }
      refuseForbidden(await sample(true));
      if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit during the observation.");
      checkComputerIdle();
      afterConnectionSeconds = Math.floor((performance.now() - connectedAt) / 1000);
    } catch (error) {
      fail(error);
    }
  }
  const homeInfo = lstatSync(home, { throwIfNoEntry: false });
  const observed = await system.finish();
  // An app that quits during the diagnostics doesn't leave a green result.
  if (!appAlive() && stepResults.every(({ status }) => status === "passed")) {
    fail(new Stop("app-stopped", "Clawtrate quit during the diagnostics."));
  }
  const result: RawResult = {
    mode,
    onEngine: true,
    testedCommit: process.env.FIRST_RUN_TESTED_COMMIT ?? null,
    pullRequestHead: process.env.FIRST_RUN_PULL_REQUEST_HEAD || null,
    releaseVersion: process.env.FIRST_RUN_RELEASE_VERSION || null,
    steps: stepResults,
    pictures,
    journey,
    gatewayVersion,
    scopes,
    appOutput: existsSync(appOutput) ? readFileSync(appOutput, "utf8") : null,
    accountSheet: null,
    accountProbe: null,
    accountTiming: {},
    systemObservation: system.lists(),
    pressCounts: { person: 0, inspection: 0, fixture: 0 },
    accessibility,
    trace: [],
    diagnostics: {
      activeDeveloperDirectory: developerTools?.activeDirectory ?? false,
      gitIsAppleStub: developerTools?.git === "/usr/bin/git",
      otherGits: developerTools?.otherGits ?? 0,
      ...observed,
      notFoundAdvancedCount: null,
      afterConnectionSeconds,
      homeMode: homeInfo ? (homeInfo.mode & 0o777).toString(8) : null,
      homeOwnedByAppUser: homeInfo?.uid === process.geteuid?.(),
      homeIsDirectory: homeInfo?.isDirectory() === true,
    },
  };
  // The full messages stay on the runner, beside the app's own output.
  writeFileSync(join(raw, "steps.json"), JSON.stringify(stepResults, null, 2) + "\n");
  try {
    const checked = assertPublic(publicResult(result));
    verdict = checked.verdict;
    writeFileSync(join(out, "result.json"), JSON.stringify(checked, null, 2) + "\n");
    writeFileSync(
      join(out, "settings-read.log"),
      checked.settingsReads.lines.map((line) => `${line}\n`).join(""),
    );
  } catch (error) {
    // Something unlisted got into the result. Publish only that it was withheld.
    privately("result", error);
    verdict = "failed";
    withholdResult(out, raw);
  }
} catch (error) {
  privately("finalization", error);
  console.log("first-run: finishing the result failed");
  verdict = "failed";
  withholdResult(out, raw);
} finally {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await sleep(1000);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}
console.log(`verdict ${verdict}`);
process.exitCode = verdict === "passed" ? 0 : 1;
