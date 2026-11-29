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
import type { Server } from "node:http";
import { userInfo } from "node:os";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { INSTALL_OPENCLAW_VERSION } from "../../packages/core/src/setup.ts";
import { appEnv } from "../desktop-driver.ts";
import { installCommandLog, keeperWaitWarnings } from "./install-command-log.ts";
import { SCRIPTED_REPLY, scriptedProvider, successfulScriptedRequests } from "./provider.ts";
import {
  assertPublic,
  FIRST_MESSAGE,
  headingId,
  publicResult,
  type FixtureNote,
  type Outcome,
  type RawPicture,
  type RawResult,
  type RawStep,
  type Wait,
  withholdResult,
} from "./public-result.ts";
import {
  composerLabel,
  conversationView,
  gatewayRows,
  gatewayVersionOf,
  grantedScopes,
  pictureDecision,
  repliesIn,
  replyAfterSend,
  REQUIRED_SCOPES,
} from "./screens.ts";
import { observeMac } from "./system-observation.ts";
import { forbiddenKind, STEPS, type Element } from "./verdict.ts";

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
const profile = join(home, ".openclaw-clawtrate");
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
      installCardWatch?.kill("SIGTERM");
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

const stepResults: RawStep[] = STEPS.map((step) => ({
  step,
  status: "not-reached",
  seconds: 0,
  outcome: null,
  screenshot: null,
}));
type PressPurpose = "person" | "inspection" | "fixture";
const trace: RawResult["trace"] = [];
const pictures: RawPicture[] = [];
const pressCounts: Record<PressPurpose, number> = { person: 0, inspection: 0, fixture: 0 };
const accessibility: { rereads: number; recovered: number; lostRead: string | null } = {
  rereads: 0,
  recovered: 0,
  lostRead: null,
};
const start = performance.now();
const wallStart = Date.now();
const installOnly = process.env.FIRST_RUN_INSTALL_ONLY === "1";
let installLogOffset = 0;
const installComparison = {
  confirmAtMs: null as number | null,
  downloadingAt: null as number | null,
  onboardingAt: null as number | null,
  startAndCheckAtMs: null as number | null,
  windowReads: [] as number[],
  frameReads: [] as number[],
  stillRunning: false,
};
const seenScreens = new Set<string>();
const stillRunningCard =
  /^Still running$|A program (?:this step|an earlier setup) started is still running/i;
let installCardWatch: ChildProcess | undefined;
let installCardWatchError = false;
let leftovers: ReturnType<typeof observeLeftovers> | undefined;
const journey: RawResult["journey"] = {
  installFinishedAt: null,
  workspaceAt: null,
  replyAt: null,
  changedSinceLookAt: null,
  cards: [],
};
const gatewayVersion = {
  reported: null as string | null,
  // A build from source installs its own pin. A published release may pin another version.
  expected: mode === "release" ? null : INSTALL_OPENCLAW_VERSION,
};
const scopes = { inspected: false, seen: [] as string[] };
/** Moments of the account hand-off, in unrounded milliseconds since the start. */
const moments = {
  config: null as number | null,
  saved: null as number | null,
  sheetWaiting: null as number | null,
  railReconnecting: null as number | null,
  railConnected: null as number | null,
  sheetAdvanced: null as number | null,
};
let installLogWatch: ReturnType<typeof setInterval> | undefined;
let active = stepResults[0]!;
let latest: Element[] = [];
let child: ChildProcess | undefined;
let appData: string | undefined;
let launchError: Error | undefined;
let developerTools: { activeDirectory: boolean; git: string; otherGits: number } | undefined;
let systemPromptVisible = false;
let connectedAt: number | undefined;
let provider: Server | undefined;
let accountSheet: RawResult["accountSheet"] = null;
let accountProbe: RawResult["accountProbe"] = null;
let notFoundAdvancedCount: number | null = null;

const system = observeMac(raw);

const now = () => performance.now() - start;
const seconds = (duration: number) => Math.round(duration / 100) / 10;
const show = (error: unknown) => (error instanceof Error ? error.message : String(error));

function record(
  entry: Omit<RawResult["trace"][number], "seconds" | "step">,
  at = performance.now(),
) {
  trace.push({ ...entry, seconds: seconds(at - start), step: active.step });
  if (entry.kind === "press" && entry.performed) pressCounts[entry.purpose as PressPurpose] += 1;
}
const note = (id: FixtureNote) => record({ kind: "fixture", text: id });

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

function osascript(mode: string, target: string) {
  return run(
    "/usr/bin/osascript",
    [join(import.meta.dirname, "window.applescript"), String(child!.pid), mode, target],
    // A conversation is read child by child, which takes longer than a whole-window read.
    { timeout: mode === "conversation" ? 30_000 : 12_000 },
  ).then(({ stdout }) => stdout.trimEnd());
}

const READS = new Set(["read", "conversation"]);

async function ax(mode: string, target = ""): Promise<string> {
  if (launchError) throw new Stop("app-did-not-start", launchError.message);
  if (!child?.pid) return "";
  if (!READS.has(mode) && !appAlive()) throw new Stop("app-stopped", "Clawtrate quit.");
  try {
    return await osascript(mode, target);
  } catch (error) {
    if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit during a read.");
    // A read that System Events didn't answer gets one more try while the app is still
    // running. Presses, typing and focus are never repeated.
    if (!READS.has(mode)) throw new Stop("action-failed", `Could not ${mode}. ${show(error)}`);
    accessibility.rereads += 1;
    await sleep(1000);
    if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit before the second read.");
    try {
      const text = await osascript(mode, target);
      accessibility.recovered += 1;
      return text;
    } catch (again) {
      if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit during a read.");
      accessibility.lostRead = mode === "read" ? "window-read" : "conversation-read";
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
const nativeDialog = () => latest.some(({ role }) => role === "AXSheet" || role === "AXDialog");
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
    return await system.sample(active.step as (typeof STEPS)[number], child?.pid, atStep);
  } catch (error) {
    throw new Stop("system-observation-failed", show(error));
  }
}

async function readWindow() {
  const [snapshot, systemWindows] = await Promise.all([
    ax("read").then((text) => ({ text, at: Math.round(now()) })),
    sample(),
  ]);
  latest = parse(snapshot.text);
  if (installOnly && journey.workspaceAt === null) {
    noteInstallScreen(snapshot.at);
  }
  const at = seconds(now());
  if (hasText(/this changed since you looked/i)) journey.changedSinceLookAt ??= at;
  if (
    accountPicker() ||
    latest.some(({ role, text }) => role === "AXLandmarkNavigation" && text === "Bots")
  ) {
    journey.workspaceAt ??= at;
  }
  if (journey.replyAt === null && journey.installFinishedAt !== null) {
    const headings = [
      ...new Set(
        latest
          .filter(
            ({ role, text }) =>
              (role === "AXHeading" && text && !/^\d+$/.test(text)) ||
              (role === "AXStaticText" &&
                /^(?:Connect an account|Make your first bot)$/.test(text)) ||
              /^(?:Waiting for your gateway to reconnect|Your gateway hasn.t reconnected|Checking this account|Checking which models your gateway can use|No tasks yet|Send a message to start)/i.test(
                text,
              ),
          )
          .map(({ text }) => text),
      ),
    ];
    if (headings.length && headings.join("\n") !== journey.cards.at(-1)?.headings.join("\n")) {
      journey.cards.push({ step: active.step, seconds: at, headings });
    }
  }
  if (moments.config !== null && (firstBotForm() || composerLabel(latest))) {
    moments.sheetAdvanced ??= now();
  }
  refuseForbidden([...systemWindows, ...latest]);
  if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit before the check finished.");
}

/** The fixed screen ids and read timestamps are safe for the public comparison. */
function noteInstallScreen(at: number) {
  if (latest.some(({ role }) => role === "AXWebArea")) installComparison.windowReads.push(at);
  const action = latest.find(({ text }) =>
    /^(?:Download and check OpenClaw|Install Node\.js and OpenClaw|Set up the gateway|Start and check)/.test(
      text,
    ),
  );
  if (action?.text === "Start and check") installComparison.startAndCheckAtMs ??= at;
  for (const { role, text } of latest) {
    const id = headingId(text);
    if (id !== "unlisted" || (role === "AXHeading" && text)) seenScreens.add(id);
    if (/^Connecting$/.test(text)) seenScreens.add("connecting-to-openclaw");
    if (/^Loading your bots$/.test(text)) seenScreens.add("loading-bots");
    if (stillRunningCard.test(text)) installComparison.stillRunning = true;
  }
}

async function startInstallCardWatch() {
  const bounds = await windowBounds();
  if (!bounds) throw new Stop("lost-view-of-app", "No install window for the sampler.");
  const watcher = spawn(
    join(temp!, "watch-install-card"),
    [bounds, raw, join(raw, "03-still-running-observed.png")],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  installCardWatch = watcher;
  watcher.on("error", () => {
    installCardWatchError = true;
  });
  watcher.on("exit", (code) => {
    if (code) installCardWatchError = true;
  });
  createInterface({ input: watcher.stdout }).on("line", (line) => {
    const match = /^(\d+) (held|clear)$/.exec(line);
    if (!match) return;
    installComparison.frameReads.push(Number(match[1]) - wallStart);
    if (match[2] === "held") installComparison.stillRunning = true;
  });
  const deadline = performance.now() + 10_000;
  while (
    installComparison.frameReads.length === 0 &&
    !installCardWatchError &&
    performance.now() < deadline
  ) {
    await sleep(100);
  }
  if (installComparison.frameReads.length === 0)
    throw new Stop("install-sampler-failed", "The sampler did not capture a frame.");
}

async function observeLeftovers() {
  await sleep(5000);
  try {
    const sampledAt = seconds(now());
    const names = readdirSync(appData!);
    const installFiles = names.filter((name) =>
      /^(?:openclaw-install[.-].*(?:lock|keeper)|clawtrate-keeper)(?:[.-].*)?$/.test(name),
    );
    const { stdout } = await run("/bin/ps", ["-axww", "-o", "command="], { timeout: 5000 });
    const keepers = stdout
      .split("\n")
      .filter((line) =>
        /^\s*(?:\/bin\/)?sh -c .* clawtrate-keeper \d+(?: \d+)?\s*$/.test(line),
      ).length;
    return {
      sampledAt,
      lockFilePresent: names.includes("openclaw-install.lock"),
      lockOrKeeperFileCount: installFiles.length,
      keepers,
    };
  } catch (error) {
    privately("post-install listing", error);
    return null;
  }
}

async function waitFor(wait: Wait, ready: () => boolean | Promise<boolean>, seconds = 30) {
  const until = performance.now() + seconds * 1000;
  do {
    await readWindow();
    if (installOnly && installComparison.stillRunning)
      throw new Stop("still-running", "Setup showed a still-running card.", { waitingFor: wait });
    if (installOnly && installCardWatchError)
      throw new Stop("install-sampler-failed", "The sampler stopped.", { waitingFor: wait });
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
    await sleep(installOnly && journey.workspaceAt === null ? 100 : 600);
  } while (performance.now() < until);
  throw new Stop("screen-did-not-appear", `${wait} did not appear.`, {
    waitingFor: wait,
    lastHeading: heading(),
  });
}

async function press(
  name: string,
  purpose: PressPurpose = "person",
  how: "press" | "enter" = "press",
) {
  const at = performance.now();
  let performed = false;
  try {
    performed = (await ax(how, name)) === "ok";
    if (!performed) throw new Stop("action-failed", `Could not press ${name}.`);
  } finally {
    record({ kind: "press", text: name, purpose, performed }, at);
  }
}

/** The window and the system's own windows, read once, or null if the read failed. */
async function readElements(): Promise<Element[] | null> {
  try {
    const [snapshot, systemWindows] = await Promise.all([ax("read"), sample()]);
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

async function inspectScopes(picture: string) {
  await press("Settings", "inspection");
  await waitFor("gateway-settings", () => hasButton("Gateway") || hasText(/^Granted scopes$/));
  if (!hasText(/^Granted scopes$/)) await press("Gateway", "inspection");
  scopes.inspected = true;
  const readRows = () => {
    const rows = gatewayRows(latest);
    scopes.seen = grantedScopes(rows);
    gatewayVersion.reported = gatewayVersionOf(rows);
    return REQUIRED_SCOPES.every((scope) => scopes.seen.includes(scope));
  };
  try {
    await waitFor("granted-scopes", () => readRows() && gatewayVersion.reported !== null);
  } catch (error) {
    if (!(error instanceof Stop) || error.outcome !== "screen-did-not-appear") throw error;
    if (!readRows()) throw new Stop("scopes-missing", "Not all six scopes are granted.");
    throw new Stop("version-not-shown", "The Gateway row shows no OpenClaw version.");
  }
  await capture(picture);
  if (gatewayVersion.expected !== null && gatewayVersion.reported !== gatewayVersion.expected) {
    throw new Stop("version-mismatch", "The gateway runs another OpenClaw version.");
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
  appData = data;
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
const firstBotAction = () =>
  buttons().find(
    ({ role, text }) =>
      role === "AXButton" &&
      /^(?:Create bot|(?:Make|Create|Start) (?:your )?first bot)[.…]?$/i.test(text),
  );
const firstBotForm = () => hasText(/^Make your first bot$/) && !!firstBotAction();
const reconnecting = () =>
  hasText(/^(?:Waiting for your gateway to reconnect|Reconnecting\b|Restarting OpenClaw)/i);

/**
 * Waits for the rail's connection indicator to say Reconnecting and then, in a later frame,
 * Connected. The rail's words are hidden from Accessibility, so they are read from the picture.
 */
async function waitForGatewayReturn(deadline: number) {
  const frame = join(temp!, "first-run-connection-sample.png");
  const reader = join(temp!, "first-run-connection-label");
  let reportedReaderFailure = false;
  while (performance.now() < deadline) {
    await readWindow();
    if (reconnecting()) moments.sheetWaiting ??= now();
    const bounds = await windowBounds();
    if (bounds) {
      // The frame's moment is when its capture starts: what it shows is no later than that.
      const frameAt = now();
      await run("/usr/sbin/screencapture", ["-x", "-R", bounds, frame], { timeout: 10_000 });
      const label = await run(reader, [frame], { timeout: 8000 }).then(
        ({ stdout }) => stdout.trim(),
        () => {
          if (!reportedReaderFailure) note("label-reader-failed-once");
          reportedReaderFailure = true;
          return "";
        },
      );
      if (label === "Reconnecting") moments.railReconnecting ??= frameAt;
      if (
        label === "Connected" &&
        moments.railReconnecting !== null &&
        frameAt > moments.railReconnecting
      ) {
        moments.railConnected = frameAt;
        await capture("05-gateway-connected.png");
        return;
      }
    }
    await sleep(350);
  }
  throw new Stop("reconnect-not-observed", "Connected was not seen after Reconnecting.");
}

async function configureAccount() {
  let fixture: Awaited<ReturnType<typeof scriptedProvider>>;
  try {
    fixture = await scriptedProvider(profile, appData!, note);
    provider = fixture.server;
    fixture.applyConfig();
  } catch (error) {
    throw new Stop("fixture-failed", show(error));
  }
  moments.config = now();
  // The account is saved while the gateway restarts for the new config, before the app
  // sees it connected again, so the open picker has to notice the account by itself.
  const saving = fixture.saveAccount().then(() => {
    moments.saved = now();
  });
  void saving.catch(() => undefined);
  await waitForGatewayReturn(performance.now() + 150_000);
  try {
    await saving;
  } catch (error) {
    throw new Stop("fixture-failed", show(error));
  }
  if (!(moments.saved! < moments.railConnected!)) {
    throw new Stop("account-saved-after-reconnect", "The account was saved after Connected.");
  }
}

async function observeAccountSheet(savedAt: number): Promise<NonNullable<typeof accountSheet>> {
  const wait = 120_000;
  const deadline = savedAt + 2 * wait;
  let observedReconnect = reconnecting();
  let availableSince: number | undefined;
  const result = (outcome: string, at: number) => ({
    outcome,
    observedReconnect,
    secondsSinceAccountSaved: seconds(at - savedAt),
    secondsAvailable: availableSince === undefined ? 0 : seconds(at - availableSince),
  });
  while (true) {
    await readWindow();
    const at = performance.now();
    const waiting = reconnecting();
    const sheetOpen = accountPicker();
    const advanced = firstBotForm() || composerLabel(latest) !== null;
    if (waiting || !(sheetOpen || advanced || firstBotWelcome())) {
      observedReconnect ||= waiting;
      availableSince = undefined;
    } else {
      availableSince ??= at;
      if (advanced) return result("advanced-without-press", at);
      if (!sheetOpen) return result("closed-without-press", at);
      if (at - availableSince >= wait) return result("still-open", at);
    }
    if (at >= deadline) return result("gateway-unavailable", at);
    await sleep(600);
  }
}

/** The open conversation's Conversation region: its composer and its Transcript's turns. */
const readConversation = async () =>
  conversationView(await ax("conversation"), SCRIPTED_REPLY, FIRST_MESSAGE);

try {
  await step(0, async () => {
    noDeveloperTools();
    cleanMac();
    await system.confirmAudit();
    return "clean";
  });
  await step(1, async () => {
    launch();
    const notFound = () => hasText(/^Clawtrate didn't find OpenClaw here$/);
    const chooseLocation = () => hasText(/^Where does OpenClaw run\?$/);
    await waitFor("not-found-or-location", () => notFound() || chooseLocation(), 60);
    await ax("focus");
    const openedAutomatically = notFound();
    if (!openedAutomatically) {
      await capture("02-where-openclaw-runs.png");
      await press("This computer");
      await waitFor("not-found-card", notFound);
    }
    notFoundAdvancedCount = buttons().filter(({ text }) => text === "Advanced").length;
    if (notFoundAdvancedCount !== 1) {
      throw new Stop("advanced-control-count", "Expected one Advanced control.", {
        count: notFoundAdvancedCount,
      });
    }
    return openedAutomatically ? "not-found-automatic" : "not-found-after-this-computer";
  });
  await step(2, async () => {
    if (!hasButton("Set up OpenClaw here")) {
      throw new Stop("no-install-button", "No Set up OpenClaw here button.", {
        lastHeading: heading(),
      });
    }
    await press("Set up OpenClaw here");
    const confirmation = () =>
      buttons().find(({ role, text }) => role === "AXButton" && /^Set up OpenClaw$/i.test(text));
    await waitFor(
      "install-confirmation",
      () =>
        nativeDialog() &&
        hasText(/^Set up OpenClaw on this computer\?$/i) &&
        !!confirmation() &&
        hasButton("Cancel"),
    );
    await capture("03-mac-install-confirmation.png");
    if (installOnly) await startInstallCardWatch();
    installLogWatch = setInterval(() => {
      try {
        const output = readFileSync(appOutput, "utf8");
        if (installOnly) {
          if (/^\[install\] downloading$/m.test(output))
            installComparison.downloadingAt ??= seconds(now());
          if (/^\[install\] onboarding$/m.test(output))
            installComparison.onboardingAt ??= seconds(now());
        }
        if (!/^\[install\] set up and answering$/m.test(output)) return;
        journey.installFinishedAt = seconds(now());
        if (installOnly) leftovers = observeLeftovers();
        clearInterval(installLogWatch);
      } catch (error) {
        privately("install log", error);
        clearInterval(installLogWatch);
      }
    }, 100);
    if (installOnly) {
      const target = Number(process.env.FIRST_RUN_INSTALL_TARGET_MS);
      if (Number.isSafeInteger(target)) await sleep(Math.max(0, target - Date.now()));
      installLogOffset = readFileSync(appOutput, "utf8").length;
      installComparison.confirmAtMs = Date.now();
    }
    await press(confirmation()!.text);
    await waitFor("install-progress", () => hasText(/^Setting up OpenClaw/i), 45);
    await capture("03-install-progress.png");
    // Installed means the app has moved on: the account sheet, or the first-bot welcome.
    await waitFor("install-end", () => accountPicker() || firstBotWelcome(), 420);
    return "installed";
  });
  await step(3, async () => {
    // Connected, and the picker opened by itself. The scopes are checked after the reply,
    // in Gateway settings, and reported as a fact of their own.
    await waitFor("account-picker", accountPicker, 90);
    connectedAt = performance.now();
    if (installOnly) {
      installCardWatch?.kill("SIGTERM");
      if (accountPicker()) {
        await press("Close", "inspection");
        await waitFor("gateway-settings", () => hasButton("Settings"));
      }
      await inspectScopes("04-granted-scopes.png");
    }
    return "picker-opened-automatically";
  });
  if (!installOnly) {
    await step(4, async () => {
      if (!appData) throw new Stop("no-app-data", "The app has no data folder for this run.");
      await waitFor("untouched-account-picker", accountPicker);
      await capture("05-account-picker.png");
      await configureAccount();
      await readWindow();
      await capture("05-after-scripted-account.png");
      return "scripted-account-saved";
    });
    await step(5, async () => {
      accountSheet = await observeAccountSheet(start + moments.saved!);
      await capture("06-account-sheet-after-observation.png");
      if (accountSheet.outcome === "gateway-unavailable") {
        throw new Stop(
          "sheet-gateway-unavailable",
          "The gateway wasn't available for two minutes.",
        );
      }
      if (accountSheet.outcome === "still-open") {
        throw new Stop("sheet-still-open", "Connect an account stayed open for two minutes.");
      }
      if (accountSheet.outcome === "closed-without-press") {
        throw new Stop("sheet-closed-without-first-bot", "The picker closed by itself.");
      }
      // The hand-off is the first-bot form. A conversation that was already open doesn't count.
      await waitFor("first-bot-form", firstBotForm, 60);
      await capture("06-first-bot-setup.png");
      const composerBefore = composerLabel(latest);
      const create = firstBotAction()!.text;
      const requestsBeforeCreate = await successfulScriptedRequests(provider!);
      await press(create);
      const checking = () => hasText(/^Checking this account/i);
      const newConversation = () => {
        const label = composerLabel(latest);
        return !hasText(/^Make your first bot$/) && label !== null && label !== composerBefore;
      };
      await waitFor("account-check-or-conversation", () => checking() || newConversation(), 60);
      const checkingScreenObserved = checking();
      if (checkingScreenObserved) await capture("06-checking-account.png");
      await waitFor("new-conversation", newConversation, 60);
      const conversation = composerLabel(latest);
      accountProbe = {
        checkingScreenObserved,
        scriptedResponses: (await successfulScriptedRequests(provider!)) - requestsBeforeCreate,
      };
      const creates = trace.filter(
        ({ kind, text, performed }) => kind === "press" && performed && text === create,
      ).length;
      if (creates !== 1) {
        throw new Stop("create-pressed-more-than-once", "Create was pressed more than once.", {
          count: creates,
        });
      }
      if (accountProbe.scriptedResponses < 1) {
        throw new Stop("probe-no-scripted-response", "Create bot made no scripted request.");
      }

      // A new conversation has no Transcript region until its first message; its empty first
      // state counts as no replies. Either is read only inside the Conversation region whose
      // composer is the one Create opened.
      let before: Awaited<ReturnType<typeof readConversation>> | null = null;
      for (let tries = 0; tries < 20 && before === null; tries += 1) {
        const view = await readConversation();
        if (view.composer === conversation && repliesIn(view) !== null) before = view;
        else await sleep(500);
      }
      if (before === null) {
        throw new Stop(
          "transcript-not-found",
          "The new conversation shows neither a transcript nor its empty first state.",
        );
      }
      if ((await ax("compose")) !== "ok") throw new Stop("action-failed", "No composer focus.");
      const requestsBeforeSend = await successfulScriptedRequests(provider!);
      record({ kind: "type", text: FIRST_MESSAGE });
      await ax("type", FIRST_MESSAGE);
      await press("Return", "person", "enter");
      // A reply counts only as a new reply turn after the sent message's turn, in the Transcript
      // of the conversation Create opened, and only once the scripted provider has answered.
      const sentFrom = before;
      await waitFor(
        "scripted-reply",
        async () =>
          replyAfterSend(sentFrom, await readConversation(), conversation!, {
            answeredBeforeSend: requestsBeforeSend,
            answeredNow: await successfulScriptedRequests(provider!),
          }),
        120,
      );
      journey.replyAt = seconds(now());
      await capture("06-reply-before-scopes.png");

      await inspectScopes("06-granted-scopes.png");
      await press("Close settings", "inspection");
      await waitFor("conversation-after-inspection", () => composerLabel(latest) === conversation);
      return "replied";
    });
  }
} catch {
  // The first failing step keeps its outcome and all later steps stay not reached.
}

let verdict: string;
try {
  clearInterval(installLogWatch);
  installCardWatch?.kill("SIGTERM");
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
      afterConnectionSeconds = Math.floor((performance.now() - connectedAt) / 1000);
    } catch (error) {
      fail(error);
    }
  }
  const homeInfo = lstatSync(home, { throwIfNoEntry: false });
  const observed = await system.finish();
  // An app that quits during the diagnostics doesn't leave a green result.
  if (
    !appAlive() &&
    stepResults.slice(0, installOnly ? 4 : 6).every(({ status }) => status === "passed")
  ) {
    fail(new Stop("app-stopped", "Clawtrate quit during the diagnostics."));
  }
  const helper = existsSync(join(app, "Contents/Helpers/ClawtrateLocalGateway"))
    ? process.env.FIRST_RUN_HELPER_SOURCE === "added-by-check"
      ? "added-by-check"
      : "bundled"
    : "missing";
  const at = (moment: number | null) => (moment === null ? null : seconds(moment));
  const result: RawResult = {
    mode,
    testedCommit: process.env.FIRST_RUN_TESTED_COMMIT ?? null,
    pullRequestHead: process.env.FIRST_RUN_PULL_REQUEST_HEAD || null,
    releaseVersion: process.env.FIRST_RUN_RELEASE_VERSION || null,
    steps: stepResults,
    pictures,
    journey,
    gatewayVersion,
    scopes,
    appOutput: existsSync(appOutput) ? readFileSync(appOutput, "utf8") : null,
    accountSheet,
    accountProbe,
    accountTiming: {
      configAt: at(moments.config),
      savedAt: at(moments.saved),
      sheetWaitingAt: at(moments.sheetWaiting),
      railReconnectingAt: at(moments.railReconnecting),
      railConnectedAt: at(moments.railConnected),
      sheetAdvancedAt: at(moments.sheetAdvanced),
      savedBeforeConnected:
        moments.saved === null || moments.railConnected === null
          ? null
          : moments.saved < moments.railConnected,
    },
    pressCounts,
    accessibility,
    trace,
    diagnostics: {
      activeDeveloperDirectory: developerTools?.activeDirectory ?? false,
      gitIsAppleStub: developerTools?.git === "/usr/bin/git",
      otherGits: developerTools?.otherGits ?? 0,
      ...observed,
      notFoundAdvancedCount,
      afterConnectionSeconds,
      homeMode: homeInfo ? (homeInfo.mode & 0o777).toString(8) : null,
      homeOwnedByAppUser: homeInfo?.uid === process.geteuid?.(),
      homeIsDirectory: homeInfo?.isDirectory() === true,
      localGatewayHelper: helper,
    },
  };
  // The full messages stay on the runner, beside the app's own output.
  writeFileSync(join(raw, "steps.json"), JSON.stringify(stepResults, null, 2) + "\n");
  try {
    const sanitized = publicResult(result);
    const attemptOutput = (result.appOutput ?? "").slice(installLogOffset);
    const commands = installCommandLog(attemptOutput);
    const profileAppearedBeforeOnboarding =
      /^\[install\] the profile or its service appeared before onboarding$/m.test(attemptOutput);

    const scoped =
      sanitized.scopes.status === "verified" && sanitized.gatewayVersion.matches === true;
    const checked = assertPublic(
      installOnly
        ? {
            ...sanitized,
            verdict:
              scoped &&
              journey.installFinishedAt !== null &&
              stepResults.slice(0, 4).every(({ status }) => status === "passed")
                ? "passed"
                : "failed",
            comparison: {
              ...installComparison,
              downloadStartMs:
                installComparison.downloadingAt === null
                  ? null
                  : wallStart + Math.round(installComparison.downloadingAt * 1000),
              commands,
              keeperWaitWarnings: keeperWaitWarnings(result.appOutput ?? ""),
              profileAppearedBeforeOnboarding,
              screens: [...seenScreens],
              leftovers: (await leftovers) ?? null,
            },
          }
        : sanitized,
    );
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
  provider?.closeAllConnections();
  provider?.close();
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await sleep(1000);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}
console.log(`verdict ${verdict}`);
process.exitCode = verdict === "passed" ? 0 : 1;
