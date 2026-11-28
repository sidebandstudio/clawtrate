import { execFile, execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import type { Server } from "node:http";
import { userInfo } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { FULL_SCOPES } from "../../packages/core/src/scopes.ts";
import { INSTALL_OPENCLAW_VERSION } from "../../packages/core/src/setup.ts";
import { appEnv } from "../desktop-driver.ts";
import { SCRIPTED_REPLY, scriptedProvider, successfulScriptedRequests } from "./provider.ts";
import {
  assertPublic,
  FIRST_MESSAGE,
  publicResult,
  type FixtureNote,
  type Outcome,
  type RawResult,
  type RawStep,
  type Wait,
} from "./public-result.ts";
import { observeMac } from "./system-observation.ts";
import { forbiddenKind, STEPS, type Element } from "./verdict.ts";

// `out` is uploaded and gets only the sanitized result, screenshots and the settings-read
// log. `raw` stays on the runner: the app's own output and the system observations.
const [app = "", out = "", raw = ""] = process.argv.slice(2).map((path) => resolve(path));
const event = process.env.GITHUB_EVENT_NAME;
const temp = process.env.RUNNER_TEMP;
const inside = (child: string, parent: string) => !relative(parent, child).startsWith("..");
if (
  process.platform !== "darwin" ||
  process.arch !== "arm64" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  !["pull_request", "workflow_dispatch"].includes(event ?? "") ||
  !temp ||
  !app ||
  !out ||
  !raw ||
  !inside(out, temp) ||
  !inside(raw, temp) ||
  inside(raw, out) ||
  inside(out, raw)
) {
  throw new Error("This check requires a GitHub-hosted Apple silicon Mac.");
}
const mode = event === "pull_request" ? "pull-request" : "release";

const home = userInfo().homedir;
const profile = join(home, ".openclaw-clawtrate");
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const appOutput = join(raw, "app-output.txt");
const run = promisify(execFile);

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
  screenScreenshot: null,
}));
type PressPurpose = "person" | "inspection" | "fixture";
const trace: RawResult["trace"] = [];
const pressCounts: Record<PressPurpose, number> = { person: 0, inspection: 0, fixture: 0 };
const accessibility = { rereads: 0, recovered: 0 };
const start = performance.now();
const journey: RawResult["journey"] = {
  installFinishedAt: null,
  workspaceAt: null,
  replyAt: null,
  changedSinceLookAt: null,
  cards: [],
};
const gatewayVersion = {
  reported: null as string | null,
  // A pull request build installs its own pin. A published release may pin another version.
  expected: mode === "pull-request" ? INSTALL_OPENCLAW_VERSION : null,
};
const scopes = { inspected: false, seen: [] as string[] };
const accountTiming = {
  configAt: null as number | null,
  savedAt: null as number | null,
  reconnectNoticeAt: null as number | null,
  connectedAt: null as number | null,
  sheetAdvancedAt: null as number | null,
  savedBeforeConnected: null as boolean | null,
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
let accountSavedAt: number | undefined;
let accountSheet: RawResult["accountSheet"] = null;
let accountProbe: RawResult["accountProbe"] = null;
let notFoundAdvancedCount: number | null = null;

mkdirSync(out, { recursive: true });
mkdirSync(raw, { recursive: true });
const system = observeMac(raw);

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
    { timeout: 12_000 },
  ).then(({ stdout }) => stdout.trimEnd());
}

async function ax(mode: string, target = ""): Promise<string> {
  if (launchError) throw new Stop("app-did-not-start", launchError.message);
  if (!child?.pid) return "";
  if (mode !== "read" && !appAlive()) throw new Stop("app-stopped", "Clawtrate quit.");
  try {
    return await osascript(mode, target);
  } catch (error) {
    if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit during a read.");
    // A read that System Events didn't answer gets one more try while the app is still
    // running. Presses, typing and focus are never repeated.
    if (mode !== "read") throw new Stop("action-failed", `Could not ${mode}. ${show(error)}`);
    accessibility.rereads += 1;
    await sleep(1000);
    try {
      const text = await osascript(mode, target);
      accessibility.recovered += 1;
      return text;
    } catch (again) {
      if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit during a read.");
      throw new Stop("lost-view-of-app", `Two reads of the window failed. ${show(again)}`);
    }
  }
}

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
  const [snapshot, systemWindows] = await Promise.all([ax("read"), sample()]);
  latest = snapshot.split("\n").flatMap((line) => {
    const tab = line.indexOf("\t");
    if (tab < 0) return [];
    return [{ role: line.slice(0, tab), text: line.slice(tab + 1).trim() }];
  });
  const at = seconds(performance.now() - start);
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
  if (accountTiming.configAt !== null && (firstBotAction() || composer())) {
    accountTiming.sheetAdvancedAt ??= at;
  }
  refuseForbidden([...systemWindows, ...latest]);
  if (!appAlive()) throw new Stop("app-stopped", "Clawtrate quit before the check finished.");
}

async function waitFor(wait: Wait, ready: () => boolean, seconds = 30) {
  const until = performance.now() + seconds * 1000;
  do {
    await readWindow();
    if (ready()) return;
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

async function screenshot(file: string, wholeDisplay = false, directory = out) {
  const path = join(directory, file);
  // Capture the window's screen rectangle so the native sheet is also in the picture.
  // Before the app has a window, show the desktop.
  const bounds = wholeDisplay ? "" : await ax("bounds").catch(() => "");
  const region = /^-?\d+,-?\d+,\d+,\d+$/.test(bounds) ? ["-R", bounds] : [];
  await run("/usr/sbin/screencapture", ["-x", ...region, path], { timeout: 10_000 });
  if (!existsSync(path)) throw new Error("macOS did not save the screenshot.");
}

function fail(error: unknown) {
  active.status = "failed";
  active.message = show(error);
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
  for (const [name, wholeDisplay] of [
    [file, false],
    [file.replace(/\.png$/, "-screen.png"), true],
  ] as const) {
    try {
      await screenshot(name, wholeDisplay);
      active[wholeDisplay ? "screenScreenshot" : "screenshot"] = name;
    } catch (error) {
      if (active.status === "passed") fail(new Stop("screenshot-failed", show(error)));
    }
  }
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
const composer = () =>
  latest.some(({ role, text }) => /^AXText(?:Area|Field)$/.test(role) && /^Message /.test(text));
const firstBotAction = () =>
  buttons().find(
    ({ role, text }) =>
      role === "AXButton" &&
      /^(?:Create bot|(?:Make|Create|Start) (?:your )?first bot)[.…]?$/i.test(text),
  );
const reconnecting = () =>
  hasText(/^(?:Waiting for your gateway to reconnect|Reconnecting\b|Restarting OpenClaw)/i);

async function waitForGatewayReturn(deadline: number) {
  const name = "first-run-connection-sample.png";
  const frame = join(temp!, name);
  const reader = join(temp!, "first-run-connection-label");
  let reportedReaderFailure = false;
  while (performance.now() < deadline) {
    await readWindow();
    const sampledAt = seconds(performance.now() - start);
    if (reconnecting()) accountTiming.reconnectNoticeAt ??= sampledAt;
    // Read the rendered label even if a modal hides the shell from Accessibility.
    await screenshot(name, false, temp!);
    const label = await run(reader, [frame], { timeout: 8000 }).then(
      ({ stdout }) => stdout.trim(),
      () => {
        if (!reportedReaderFailure) note("label-reader-failed-once");
        reportedReaderFailure = true;
        return "";
      },
    );
    if (label === "Reconnecting") accountTiming.reconnectNoticeAt ??= sampledAt;
    if (
      accountTiming.reconnectNoticeAt !== null &&
      (hasText(/^Connected$/) || label === "Connected")
    ) {
      accountTiming.connectedAt = sampledAt;
      copyFileSync(frame, join(out, "05-gateway-connected.png"));
      return;
    }
    await sleep(350);
  }
  throw new Stop("reconnect-not-observed", "Connected was not seen after the restart.");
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
  accountTiming.configAt = seconds(performance.now() - start);
  // The account is saved while the gateway restarts for the new config, before the app
  // sees it connected again, so the open picker has to notice the account by itself.
  const saving = fixture.saveAccount().then(() => {
    accountSavedAt = performance.now();
    accountTiming.savedAt = seconds(accountSavedAt - start);
  });
  void saving.catch(() => undefined);
  await waitForGatewayReturn(performance.now() + 150_000);
  try {
    await saving;
  } catch (error) {
    throw new Stop("fixture-failed", show(error));
  }
  accountTiming.savedBeforeConnected = accountTiming.savedAt! < accountTiming.connectedAt!;
  if (!accountTiming.savedBeforeConnected) {
    throw new Stop("account-saved-after-reconnect", "The account was saved after Connected.");
  }
}

const shellVisible = () =>
  latest.some(({ role, text }) => role === "AXLandmarkNavigation" && text === "Bots") ||
  hasButton("Settings") ||
  hasText(/^Make your first bot$|^Connect an account$/i);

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
    const now = performance.now();
    const waiting = reconnecting();
    const sheetOpen = accountPicker();
    const advanced = !!firstBotAction() || composer();
    if (waiting || !(sheetOpen || advanced || firstBotWelcome())) {
      observedReconnect ||= waiting;
      availableSince = undefined;
    } else {
      availableSince ??= now;
      if (advanced) return result("advanced-without-press", now);
      if (!sheetOpen) return result("closed-without-press", now);
      if (now - availableSince >= wait) return result("still-open", now);
    }
    if (now >= deadline) return result("gateway-unavailable", now);
    await sleep(600);
  }
}

/** The connected gateway's version, from the Gateway row of Gateway settings. */
function shownVersion() {
  for (const { text } of latest) {
    const match = /^(?:OpenClaw )?(\d{4}\.\d{1,2}\.\d{1,2})$/.exec(text);
    if (match) return match[1]!;
  }
  return null;
}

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
      await screenshot("02-where-openclaw-runs.png");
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
    await screenshot("03-mac-install-confirmation.png");
    installLogWatch = setInterval(() => {
      const log = readFileSync(appOutput, "utf8");
      if (!/^\[install\] set up and answering$/m.test(log)) return;
      journey.installFinishedAt = seconds(performance.now() - start);
      clearInterval(installLogWatch);
    }, 100);
    await press(confirmation()!.text);
    await waitFor("install-progress", () => hasText(/^Setting up OpenClaw/i), 45);
    await screenshot("03-install-progress.png");
    await waitFor(
      "install-end",
      () => hasText(/^OpenClaw is running$|^Connecting to OpenClaw/i) || shellVisible(),
      420,
    );
    return "installed";
  });
  await step(3, async () => {
    // Connected, and the picker opened by itself. The scopes are checked after the reply,
    // in Gateway settings, and reported as a fact of their own.
    await waitFor("account-picker", accountPicker, 90);
    connectedAt = performance.now();
    return "picker-opened-automatically";
  });
  await step(4, async () => {
    if (!appData) throw new Stop("no-app-data", "The app has no data folder for this run.");
    await waitFor("untouched-account-picker", accountPicker);
    await screenshot("05-account-picker.png");
    await configureAccount();
    await readWindow();
    await screenshot("05-after-scripted-account.png");
    return "scripted-account-saved";
  });
  await step(5, async () => {
    accountSheet = await observeAccountSheet(accountSavedAt!);
    await screenshot("06-account-sheet-after-observation.png");
    if (accountSheet.outcome === "gateway-unavailable") {
      throw new Stop("sheet-gateway-unavailable", "The gateway wasn't available for two minutes.");
    }
    if (accountSheet.outcome === "still-open") {
      throw new Stop("sheet-still-open", "Connect an account stayed open for two minutes.");
    }
    if (accountSheet.outcome === "closed-without-press") {
      throw new Stop("sheet-closed-without-first-bot", "The picker closed by itself.");
    }
    await waitFor("first-conversation-or-first-bot", () => composer() || !!firstBotAction(), 60);
    const action = firstBotAction();
    if (action) {
      await screenshot("06-first-bot-setup.png");
      const requestsBeforeCreate = await successfulScriptedRequests(provider!);
      await press(action.text);
      const checking = () => hasText(/^Checking this account/i);
      await waitFor("account-check-or-conversation", () => checking() || composer(), 60);
      const checkingScreenObserved = checking();
      if (checkingScreenObserved) {
        await screenshot("06-checking-account.png");
        await waitFor("composer", composer, 60);
      }
      accountProbe = {
        checkingScreenObserved,
        scriptedResponses: (await successfulScriptedRequests(provider!)) - requestsBeforeCreate,
      };
      if (accountProbe.scriptedResponses < 1) {
        throw new Stop("probe-no-scripted-response", "Create bot made no scripted request.");
      }
    }
    if ((await ax("compose")) !== "ok") throw new Stop("action-failed", "No composer focus.");
    const replies = () => latest.filter(({ text }) => text.includes(SCRIPTED_REPLY)).length;
    const beforeSending = replies();
    record({ kind: "type", text: FIRST_MESSAGE });
    await ax("type", FIRST_MESSAGE);
    await press("Return", "person", "enter");
    await waitFor("scripted-reply", () => replies() > beforeSending, 120);
    journey.replyAt = seconds(performance.now() - start);
    await screenshot("06-reply-before-scopes.png");

    await press("Settings", "inspection");
    await waitFor("gateway-settings", () => hasButton("Gateway") || hasText(/^Granted scopes$/));
    if (!hasText(/^Granted scopes$/)) await press("Gateway", "inspection");
    scopes.inspected = true;
    const granted = () => {
      scopes.seen = [...new Set(latest.flatMap(({ text }) => text.split(/[, ]+/)))].filter((word) =>
        (FULL_SCOPES as readonly string[]).includes(word),
      );
      return scopes.seen.length === FULL_SCOPES.length;
    };
    try {
      await waitFor("granted-scopes", granted);
    } catch (error) {
      if (error instanceof Stop && error.outcome === "screen-did-not-appear")
        throw new Stop("scopes-missing", "Not all six scopes are granted.");
      throw error;
    }
    await screenshot("06-granted-scopes.png");
    gatewayVersion.reported = shownVersion();
    if (gatewayVersion.reported === null) {
      throw new Stop("version-not-shown", "Gateway settings show no OpenClaw version.");
    }
    if (gatewayVersion.expected !== null && gatewayVersion.reported !== gatewayVersion.expected) {
      throw new Stop("version-mismatch", "The gateway runs another OpenClaw version.");
    }
    await press("Close settings", "inspection");
    await waitFor("conversation-after-inspection", () => replies() > beforeSending);
    return "replied";
  });
} catch {
  // The first failing step keeps its outcome and all later steps stay not reached.
} finally {
  clearInterval(installLogWatch);
  let afterConnectionSeconds: number | null = null;
  if (connectedAt !== undefined && !systemPromptVisible && active.status !== "failed") {
    const until = connectedAt + 60_000;
    try {
      while (performance.now() < until) {
        refuseForbidden(await sample());
        await sleep(1000);
      }
      refuseForbidden(await sample(true));
      afterConnectionSeconds = Math.floor((performance.now() - connectedAt) / 1000);
      await screenshot("after-connect-observation-screen.png", true);
    } catch (error) {
      fail(error);
      await screenshot("after-connect-observation-screen.png", true).catch(() => undefined);
    }
  }
  const homeInfo = lstatSync(home, { throwIfNoEntry: false });
  const observed = await system.finish();
  const helper = existsSync(join(app, "Contents/Helpers/ClawtrateLocalGateway"))
    ? process.env.FIRST_RUN_HELPER_SOURCE === "added-by-check"
      ? "added-by-check"
      : "bundled"
    : "missing";
  const result: RawResult = {
    mode,
    testedCommit: process.env.FIRST_RUN_TESTED_COMMIT ?? null,
    pullRequestHead: process.env.FIRST_RUN_PULL_REQUEST_HEAD || null,
    releaseVersion: process.env.FIRST_RUN_RELEASE_VERSION || null,
    steps: stepResults,
    journey,
    gatewayVersion,
    scopes,
    appOutput: existsSync(appOutput) ? readFileSync(appOutput, "utf8") : null,
    accountSheet,
    accountProbe,
    accountTiming,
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
  let answer: object;
  let verdict = "failed";
  let settingsReads: string[] = [];
  try {
    const checked = assertPublic(publicResult(result));
    ({ verdict } = checked);
    settingsReads = checked.settingsReads.lines;
    answer = checked;
  } catch {
    // Something unlisted got into the result. Publish only that it was withheld.
    answer = { verdict, failure: "step-failed", withheld: true };
  }
  writeFileSync(join(out, "result.json"), JSON.stringify(answer, null, 2) + "\n");
  writeFileSync(join(out, "settings-read.log"), settingsReads.map((line) => `${line}\n`).join(""));
  provider?.closeAllConnections();
  provider?.close();
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await sleep(1000);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  console.log(`verdict ${verdict}`);
  if (verdict !== "passed") process.exitCode = 1;
}
