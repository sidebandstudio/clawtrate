// The packaged app's first launch on its engine with real secure storage, in two launches of the
// same build, each on a fresh data folder under a Keychain name of its own:
// - an empty profile, first: its window comes up and answers, it quits normally, it never asks
//   whether secure storage is available, and it writes no pairing file;
// - the control: a disposable placeholder (no record, nothing secret) where a machine's pairing
//   is kept. It asks secure storage at least once, and is just as usable.
// The app writes its constant check lines (`KEYCHAIN_CHECK_SIGNALS`) only under a packaged launch
// check's own name: that the real secure-storage box is in use, and each availability ask.
//
// Run by the `keychain` job of `.github/workflows/ci.yml` alone (its title holds "Keychain",
// which that job's `-g` selects). Without that job's CLAWTRATE_CHECK_KEYCHAIN=1 and
// CLAWTRATE_CHECK_KEYCHAIN_PATH it is skipped. With them it fails before any launch, and before
// any `security` call but reading the default keychain, unless it is on a GitHub-hosted runner
// whose default keychain is the job's throwaway one under the runner's temporary folder: it must
// never touch a person's Keychain.

import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { KEYCHAIN_CHECK_SIGNALS } from "../apps/desktop/src/main/secret-box.ts";
import { MESSAGE_BODIES, timesAcross } from "./message-bodies.ts";
import { ONE_PANE_BELOW } from "../packages/ui/src/layout.ts";
import { ScriptedAgent } from "../packages/agents/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";
import {
  createEngineClient,
  createEngineSession,
  engineLink,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { FORBIDDEN_PORTS } from "../e2e/ports.ts";
import { backgroundEngineHome, ON_ENGINE } from "../apps/desktop/src/engine/mode.ts";
import { recordSuccessor } from "../e2e/run-record.ts";
import { writeSandbox } from "../e2e/setup-sandbox.ts";
import { gatedSpawn, processIdentity } from "../e2e/processes.ts";
import { debuggingPort } from "./desktop-driver.ts";
import {
  CHECKOUT,
  launchArgs,
  launchPlace,
  packagedExecutable,
  processesUsing,
} from "./global-setup.ts";
import { quitWithin } from "./quit.ts";

const APP = process.env.CLAWTRATE_PACKAGED_APP ?? "";
const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE ?? "";
const RECORD = process.env.CLAWTRATE_PACKAGED_RECORD ?? "";
/** Set by the `keychain` job: its runner's default login keychain is the disposable one it made. */
const KEYCHAIN_CHECK = process.env.CLAWTRATE_CHECK_KEYCHAIN === "1";
const KEYCHAIN_PATH = process.env.CLAWTRATE_CHECK_KEYCHAIN_PATH ?? "";

/** The two files a pairing is kept in, in the app's data folder: the other computer, a machine. */
const PAIRING_FILES = ["other-computer", "machine"];

/** Each step's bound, so that two launches and their checks end within the test's time. */
const MS = {
  /** One `security` call. */
  security: 10_000,
  /** The app's debugging port: `debuggingPort`'s own deadline. */
  port: 30_000,
  connect: 15_000,
  window: 60_000,
  title: 10_000,
  connected: 60_000,
  visible: 10_000,
  quit: 15_000,
  /** The app's helpers ending after it. */
  helpers: 10_000,
};
/** At most four `security` calls a launch: one look before, one after, a removal and a look. */
const LAUNCH_MS =
  4 * MS.security +
  MS.port +
  MS.connect +
  MS.window +
  MS.title +
  MS.connected +
  MS.visible +
  MS.quit +
  MS.helpers;
/** Reading the default keychain, writing two sandboxes, and room for the runner's own pauses. */
const SETUP_MS = MS.security + 30_000;

/** The job's throwaway keychain's name: `clawtrate-check-<16 hex>.keychain-db`. */
const THROWAWAY = /^clawtrate-check-[0-9a-f]{16}\.keychain-db$/;

/**
 * Fails unless this is a GitHub-hosted runner whose default keychain is exactly the job's
 * throwaway one, directly in the runner's temporary folder. It reads only the default keychain.
 */
function requireThrowawayKeychain(): void {
  expect(process.env.GITHUB_ACTIONS, "on GitHub Actions").toBe("true");
  expect(process.env.RUNNER_ENVIRONMENT, "on a GitHub-hosted runner").toBe("github-hosted");
  const temp = process.env.RUNNER_TEMP ?? "";
  expect(isAbsolute(temp), "the runner's temporary folder").toBe(true);
  const canonicalTemp = realpathSync.native(temp);
  expect(isAbsolute(KEYCHAIN_PATH), "the keychain's path").toBe(true);
  expect(basename(KEYCHAIN_PATH), "the job's throwaway keychain's name").toMatch(THROWAWAY);
  expect(realpathSync.native(dirname(KEYCHAIN_PATH)), "directly in that folder").toBe(
    canonicalTemp,
  );
  // The file itself, not a link to another keychain.
  expect(realpathSync.native(KEYCHAIN_PATH), "the keychain itself").toBe(
    join(canonicalTemp, basename(KEYCHAIN_PATH)),
  );
  const found = spawnSync("security", ["default-keychain"], {
    encoding: "utf8",
    timeout: MS.security,
  });
  expect(found.status, "security default-keychain").toBe(0);
  expect(found.stdout.trim().replace(/^"|"$/g, ""), "the default keychain").toBe(KEYCHAIN_PATH);
}

/**
 * Whether the item is in the throwaway keychain, from its metadata only: `security` exits 44
 * when there is no such item, and anything else but 0 is a failure, never taken as absent.
 */
function keychainHolds(service: string, account: string): boolean {
  const found = spawnSync(
    "security",
    ["find-generic-password", "-s", service, "-a", account, KEYCHAIN_PATH],
    { timeout: MS.security },
  );
  if (found.status === 0) return true;
  if (found.status === 44) return false;
  throw new Error(`security find-generic-password failed with ${found.status ?? found.signal}`);
}

type Hello = { state: { connection: { status: string } } };
const hello = (view: Page) =>
  view.evaluate(async () => {
    const host = (window as unknown as { clawtrateHost: { hello(): Promise<unknown> } })
      .clawtrateHost;
    return (await host.hello()) as Hello;
  });

/** How many of the app's output lines are exactly `line`. */
const linesOf = (log: string, line: string) => log.split("\n").filter((l) => l === line).length;

type Launch = { userData: string; box: number; asked: number };

/**
 * One launch on a fresh data folder under a Keychain name of its own: `prepare` runs on the
 * empty folder first. The window comes up and answers on its engine, and the app quits normally
 * with its helpers. Its item, if one was made, is removed by its exact name.
 */
async function launchUnderOwnName(
  run: string,
  label: string,
  prepare: (userData: string) => void,
): Promise<Launch> {
  // A name of this launch's own: safeStorage keeps its key in "<name> Safe Storage" / "<name> Key".
  const hex = randomBytes(8).toString("hex");
  const name = `Clawtrate Check ${hex}`;
  const service = `${name} Safe Storage`;
  const account = `${name} Key`;
  expect(keychainHolds(service, account), `${label}: no item of its own before it`).toBe(false);

  const parent = join(run, `engine-keychain-${label}`);
  mkdirSync(parent);
  const sandbox = writeSandbox({ instance: INSTANCE, parent });
  const userData = realpathSync.native(sandbox.appData);
  expect(readdirSync(userData), `${label}: the data folder starts empty`).toEqual([]);
  prepare(userData);

  const dir = join(run, `engine-keychain-${label}-launch`);
  const place = launchPlace(dir);
  // The account's own home for the Security framework, so the app finds the default keychain,
  // which the test requires to be the throwaway one (as the gateway's Keychain check does).
  delete place.env.CFFIXED_USER_HOME;
  place.env.HOME = homedir();
  const logPath = join(dir, "app.log");
  const logFd = openSync(logPath, "a", 0o600);
  const gated = gatedSpawn(
    spawn,
    packagedExecutable(APP),
    [...launchArgs(userData, sandbox.file, CHECKOUT), `--clawtrate-keychain-check=${hex}`],
    { cwd: place.cwd, env: place.env, stdio: ["ignore", logFd, logFd] },
  );
  const child = gated.child;
  const exited = new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", resolve);
  });
  try {
    const found = processIdentity(child.pid!);
    if (found.state !== "alive") throw new Error("could not record the app's process");
    if (RECORD) recordSuccessor(RECORD, { pid: child.pid!, identity: found.identity });
  } catch (error) {
    gated.abort();
    closeSync(logFd);
    throw error;
  }
  gated.release();

  let cdp: Browser | undefined;
  let failed = true;
  try {
    cdp = await chromium.connectOverCDP(
      `http://127.0.0.1:${await debuggingPort(userData, child)}`,
      { timeout: MS.connect },
    );
    // The window is up, within the first launch's time.
    await expect
      .poll(() => cdp!.contexts().flatMap((context) => context.pages()).length, {
        timeout: MS.window,
      })
      .toBe(1);
    const view = cdp.contexts().flatMap((context) => context.pages())[0]!;
    await expect(view).toHaveTitle("Clawtrate", { timeout: MS.title });
    // And it answers: the host replies, on the engine it started.
    await expect
      .poll(async () => (await hello(view)).state.connection.status, { timeout: MS.connected })
      .toBe("connected");
    await expect(view.locator("body")).toBeVisible({ timeout: MS.visible });
    failed = false;
  } finally {
    // A normal quit, within the teardown's bounds, with its helpers.
    const quit = await quitWithin(
      () => child.kill("SIGTERM"),
      () => exited,
      async () => cdp?.close(),
      MS.quit,
    );
    if (!quit) {
      child.kill("SIGKILL");
      await exited;
    }
    closeSync(logFd);
    // The item's metadata, for cleanup and as a note only: it is not what this test checks.
    let made = false;
    try {
      made = keychainHolds(service, account);
    } finally {
      test.info().annotations.push({
        type: `${label}: keychain item`,
        description: made ? `"${service}" was made` : `"${service}" was not made`,
      });
      // This launch's own item, by its exact name, account and keychain, and checked gone.
      if (made) {
        spawnSync(
          "security",
          ["delete-generic-password", "-s", service, "-a", account, KEYCHAIN_PATH],
          { timeout: MS.security },
        );
        expect(keychainHolds(service, account), `${label}: its item is removed`).toBe(false);
      }
    }
    // On a failure, the app's last lines, as the other Keychain launches print them.
    if (failed || !quit)
      console.log(`--- ${label}: app log:\n${readFileSync(logPath, "utf8").slice(-4_000)}`);
    expect(quit, `${label}: the app quits within ${MS.quit / 1000} seconds`).toBe(true);
    await expect
      .poll(() => processesUsing(userData), {
        timeout: MS.helpers,
        message: `${label}: the app's helpers end with it`,
      })
      .toEqual([]);
  }
  const log = readFileSync(logPath, "utf8");
  return {
    userData,
    box: linesOf(log, KEYCHAIN_CHECK_SIGNALS.box),
    asked: linesOf(log, KEYCHAIN_CHECK_SIGNALS.asked),
  };
}

test("starts on its engine with real Keychain storage and nothing saved, without asking whether secure storage is available; a launch with a file there asks", async () => {
  test.skip(process.platform !== "darwin", "secure storage here is the macOS Keychain");
  test.skip(!ON_ENGINE, "this is the app on its engine");
  test.skip(
    !KEYCHAIN_CHECK || !KEYCHAIN_PATH,
    "run by the keychain job only, with CLAWTRATE_CHECK_KEYCHAIN=1 and CLAWTRATE_CHECK_KEYCHAIN_PATH naming its throwaway default keychain",
  );
  test.setTimeout(SETUP_MS + 2 * LAUNCH_MS);
  // Before any launch, and before any other `security` call.
  requireThrowawayKeychain();
  const run = process.env.CLAWTRATE_PACKAGED_PLACE!;

  // 1. The empty profile, first.
  const empty = await launchUnderOwnName(run, "empty", () => {});
  console.log(
    `keychain check, empty profile: box in use ${empty.box}, availability asks ${empty.asked}`,
  );
  expect(empty.box, "empty profile: the real secure-storage box is in use").toBe(1);
  expect(empty.asked, "empty profile: secure storage's availability is never asked").toBe(0);
  // Nothing was paired, so nothing was sealed into a pairing file.
  for (const file of PAIRING_FILES)
    expect(existsSync(join(empty.userData, file)), `empty profile: no ${file} file`).toBe(false);

  // 2. The control: a placeholder where a machine's pairing is kept.
  const control = await launchUnderOwnName(run, "control", (userData) =>
    writeFileSync(join(userData, "machine"), "placeholder: not a sealed record\n", {
      mode: 0o600,
    }),
  );
  console.log(
    `keychain check, control: box in use ${control.box}, availability asks ${control.asked}`,
  );
  expect(control.box, "control: the real secure-storage box is in use").toBe(1);
  expect(control.asked, "control: secure storage's availability is asked").toBeGreaterThan(0);

  for (const label of ["empty", "control"])
    rmSync(join(run, `engine-keychain-${label}`), { recursive: true, force: true });
});

// F-003 F-104 F-287, sealed and reopened offline. One profile, at one absolute data folder for the
// whole sequence (the kept view's folder is named by a hash of it), four launches, each a new
// process ended by a normal quit:
// - A1, Keychain name A: a local control on This Mac, then a computer paired by a setup code (an
//   engine in this test's own process, with a scripted agent, on loopback), one exchange there,
//   left open. The pairing and the kept view are sealed under A.
// - A2, name A, the paired computer stopped: the kept chat is shown at once, from the sealed
//   records, while the app says it syncs. Nothing waits for a connection.
// - B, a new name B: another key. The sealed records can't be opened, so nothing of the paired
//   computer shows; This Mac and its control do, and the sealed records are left as they were.
//   A different key, not a locked Keychain.
// - A3, name A again: the same kept chat opens, so B destroyed nothing.
// Nothing secret goes into an assertion's words, an annotation or a file this test writes: the
// setup link is only ever handed to the window, and no app log is printed.

/** The window's bridge: one command, and its answer. */
const send = <T>(view: Page, command: Record<string, unknown>) =>
  view.evaluate(
    async (command) =>
      (
        window as unknown as { clawtrateHost: { send(command: unknown): Promise<unknown> } }
      ).clawtrateHost.send(command),
    command,
  ) as Promise<T>;

type Shown = {
  state: {
    connection: {
      status: string;
      gatewayId: string | null;
      target: number;
      computer?: string;
      otherComputer?: { current: boolean; name: string; here: string };
      saved?: { tasks: string[] };
    };
    bots: { id: string; name: string }[];
  };
};
const shownState = (view: Page) => hello(view) as unknown as Promise<Shown>;

/**
 * How many times `words` appear in the chat's message bodies on screen, across all of them: never
 * its title, which a task made without one takes from its first message.
 */
const timesIn = async (view: Page, words: string) =>
  timesAcross(await view.getByTestId("transcript").locator(MESSAGE_BODIES).allInnerTexts(), words);

/** `text` as it reads in a regular expression. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How many times `words` appear anywhere in the chat on screen, its title included. */
const timesInTranscript = async (view: Page, words: string) =>
  timesAcross([await view.getByTestId("transcript").innerText()], words);

/** The sealed records of the pairing and of its kept view, each file's bytes by its name. */
function sealedRecords(userData: string): Map<string, Buffer> {
  const records = new Map<string, Buffer>();
  const computer = join(userData, "other-computer");
  if (existsSync(computer)) records.set("other-computer", readFileSync(computer));
  const views = join(userData, "machine-views");
  const walk = (dir: string, under: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path, `${under}${name}/`);
      else records.set(`machine-views/${under}${name}`, readFileSync(path));
    }
  };
  walk(views, "");
  return records;
}

/**
 * Another computer's engine in this process: a bot whose agent says `reply` to each message. The
 * app reaches it at this computer's own address, so it runs in the folder the app looks in, with
 * the control socket `serve` opens there.
 */
async function pairedComputer(home: string, secret: string, reply: string) {
  const engine = await startEngine({
    home,
    ownerSecret: secret,
    agents: new Map(
      AGENTS.map((kind) => [
        kind,
        new ScriptedAgent({ turns: [[{ type: "say", pieces: [reply] }]] }),
      ]),
    ),
    env: {},
    control: { platform: process.platform },
    computer: { host: "keychain-check-studio", os: "macOS 26.1", arch: "arm64" },
  });
  expect(FORBIDDEN_PORTS.includes(engine.port), "the paired computer's port").toBe(false);
  const owner = createEngineClient({
    credential: secret,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  try {
    await expect
      .poll(() => owner.state.connection.status, {
        timeout: MS.connected,
        message: "the paired computer's owner connects",
      })
      .toBe("connected");
  } catch (error) {
    // Nothing left running when it can't be set up.
    owner.stop();
    await engine.close();
    throw error;
  }
  return {
    engine,
    owner,
    /** A setup link for this engine, handed to the window and never shown. */
    link: async () => {
      const { code } = (await owner.call("device.code.create", {})) as { code: string };
      return engineLink(`127.0.0.1:${engine.port}`, code);
    },
    close: async () => {
      owner.stop();
      await engine.close();
    },
  };
}

/**
 * An owner's secret for the paired computer, of this run only: a test's own prefix and fresh
 * randomness, taken again until it holds as many different characters as the engine asks.
 */
function ownerSecret(): string {
  for (;;) {
    const secret = `keychain-check-${randomBytes(32).toString("base64url")}`;
    if (secret.length >= 32 && new Set(secret).size >= 16) return secret;
  }
}

/** A line for the run's evidence: the step and what held, never a path, id, value or log. */
const marker = (words: string) => console.log(`keychain reopen: ${words}`);

/**
 * One launch on the given profile under the Keychain name `hex`: no earlier debugging port file
 * is read, `act` runs once its window is up, and the app quits normally with its helpers. The
 * Keychain item is kept: the sequence uses it again, and the test removes it at its end. Its
 * failures name the launch; the app's log is never printed.
 */
async function launchProfile(
  run: string,
  label: string,
  profile: { userData: string; sandbox: string },
  hex: string,
  act: (view: Page) => Promise<void>,
): Promise<{ box: number }> {
  const { userData, sandbox } = profile;
  rmSync(join(userData, "DevToolsActivePort"), { force: true });
  const dir = join(run, `keychain-reopen-${label}`);
  const place = launchPlace(dir);
  delete place.env.CFFIXED_USER_HOME;
  place.env.HOME = homedir();
  const logPath = join(dir, "app.log");
  const logFd = openSync(logPath, "a", 0o600);
  const gated = gatedSpawn(
    spawn,
    packagedExecutable(APP),
    [...launchArgs(userData, sandbox, CHECKOUT), `--clawtrate-keychain-check=${hex}`],
    { cwd: place.cwd, env: place.env, stdio: ["ignore", logFd, logFd] },
  );
  const child = gated.child;
  // How it ended: its exit's code and signal, or a process error, which is no proof it ended.
  const exited = new Promise<{ code: number | null; signal: string | null } | { error: true }>(
    (resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
      child.once("error", () => resolve({ error: true }));
    },
  );
  try {
    const found = processIdentity(child.pid!);
    if (found.state !== "alive") throw new Error(`${label}: could not record the app's process`);
    if (RECORD) recordSuccessor(RECORD, { pid: child.pid!, identity: found.identity });
  } catch (error) {
    gated.abort();
    closeSync(logFd);
    throw error;
  }
  gated.release();
  let cdp: Browser | undefined;
  let failed = false;
  try {
    cdp = await chromium.connectOverCDP(
      `http://127.0.0.1:${await debuggingPort(userData, child)}`,
      { timeout: MS.connect },
    );
    await expect
      .poll(() => cdp!.contexts().flatMap((context) => context.pages()).length, {
        timeout: MS.window,
        message: `${label}: its window`,
      })
      .toBe(1);
    const view = cdp.contexts().flatMap((context) => context.pages())[0]!;
    await expect(view, `${label}: its window's title`).toHaveTitle("Clawtrate", {
      timeout: MS.title,
    });
    await act(view);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const quit = await quitWithin(
      () => child.kill("SIGTERM"),
      () => exited,
      async () => cdp?.close(),
      MS.quit,
    );
    if (!quit) {
      child.kill("SIGKILL");
      await exited;
    }
    closeSync(logFd);
    // Bounded either way; after a failure above, that failure stays the error.
    let ended = quit;
    for (let i = 0; i < MS.helpers / 200 && processesUsing(userData).length > 0; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 200));
    ended &&= processesUsing(userData).length === 0;
    // A normal quit: the app's own exit after SIGTERM, with code 0 or by that signal; never a crash,
    // a forced kill, or a process error.
    const how = await exited;
    const normal =
      quit &&
      !("error" in how) &&
      (how.code === 0 || (how.code === null && how.signal === "SIGTERM"));
    if (failed) {
      if (!ended || !normal) marker(`${label}: also did not end cleanly after the failure`);
    } else {
      expect(quit, `${label}: the app quits within ${MS.quit / 1000} seconds`).toBe(true);
      expect(normal, `${label}: the app ends by its normal quit, not a crash or an error`).toBe(
        true,
      );
      expect(processesUsing(userData), `${label}: the app's helpers end with it`).toEqual([]);
    }
  }
  return { box: linesOf(readFileSync(logPath, "utf8"), KEYCHAIN_CHECK_SIGNALS.box) };
}

/** Each step of the sequence's launches, bounded: four launches and the paired computer. */
const REOPEN_MS = 4 * (LAUNCH_MS + 2 * MS.connected) + SETUP_MS + 60_000;

test("F-003 F-104 F-287 reopens a paired computer's sealed chat offline under its own Keychain name, and not under another (Keychain)", async () => {
  test.skip(process.platform !== "darwin", "secure storage here is the macOS Keychain");
  test.skip(!ON_ENGINE, "this is the app on its engine");
  test.skip(
    !KEYCHAIN_CHECK || !KEYCHAIN_PATH,
    "run by the keychain job only, with CLAWTRATE_CHECK_KEYCHAIN=1 and CLAWTRATE_CHECK_KEYCHAIN_PATH naming its throwaway default keychain",
  );
  test.setTimeout(REOPEN_MS);
  // Before any launch, and before any other `security` call.
  requireThrowawayKeychain();
  const run = process.env.CLAWTRATE_PACKAGED_PLACE!;
  const mark = randomBytes(4).toString("hex");
  const names = { a: randomBytes(8).toString("hex"), b: randomBytes(8).toString("hex") };
  const items = (hex: string) => ({
    service: `Clawtrate Check ${hex} Safe Storage`,
    account: `Clawtrate Check ${hex} Key`,
  });
  for (const hex of [names.a, names.b])
    expect(keychainHolds(items(hex).service, items(hex).account), "no item of this run's yet").toBe(
      false,
    );
  const control = `Local control ${mark}`;
  const question = `Remote question ${mark}`;
  const reply = `Remote reply ${mark}`;
  const remoteBot = `Studio ${mark}`;
  // Short, as a control socket's path has a limit.
  const parent = mkdtempSync("/private/tmp/ck-");
  const written = writeSandbox({ instance: INSTANCE, parent });
  // The one absolute data folder of the whole sequence.
  const profile = { userData: realpathSync.native(written.appData), sandbox: written.file };
  const secret = ownerSecret();
  const studioHome = backgroundEngineHome("sandbox", profile.userData, homedir);
  let studio: Awaited<ReturnType<typeof pairedComputer>> | undefined;
  let key = "";
  let problems: string[] = [];
  try {
    studio = await pairedComputer(studioHome, secret, reply);
    // The paired computer's bot, made by its owner.
    const owning = createEngineSession(studio.owner);
    await owning.apply({
      type: "createBot",
      name: remoteBot,
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      job: "Answers the keychain check.",
      stamp: {
        gatewayId: studio.owner.state.connection.gatewayId,
        target: studio.owner.state.connection.target,
      },
    });
    owning.dispose();

    // A1: seal under name A.
    const a1 = await launchProfile(run, "A1", profile, names.a, async (view) => {
      await expect
        .poll(async () => (await shownState(view)).state.connection.status, {
          timeout: MS.connected,
          message: "A1: This Mac's engine connects",
        })
        .toBe("connected");
      const here = (await shownState(view)).state.connection;
      await send(view, {
        type: "createBot",
        name: control,
        avatar: null,
        account: null,
        provider: "codex",
        // A model id the window's checks take, as the scripted agents run.
        model: "gpt-5",
        effort: null,
        job: "Stays on This Mac.",
        stamp: { gatewayId: here.gatewayId, target: here.target },
      });
      await expect(
        view.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${control}(,|$)`) }),
        "A1: the local control is listed",
      ).toBeVisible({ timeout: MS.connected });
      // The setup link goes to the window alone: a failure says so without its words.
      let answer: { kind: string };
      try {
        answer = await send<{ kind: string }>(view, {
          type: "otherComputerConnect",
          text: await studio!.link(),
        });
      } catch {
        throw new Error("A1: the window refused the setup code");
      }
      expect(answer.kind, "A1: the setup code pairs").toBe("connected");
      const bot = view
        .getByTestId("bot-list")
        .getByRole("button", { name: new RegExp(`^${remoteBot}(,|$)`) });
      await expect(bot, "A1: the paired computer's bot is listed").toBeVisible({
        timeout: MS.connected,
      });
      const botId = (await shownState(view)).state.bots.find((each) => each.name === remoteBot)!.id;
      ({ key } = await send<{ key: string }>(view, {
        type: "createTask",
        botId,
        text: question,
        label: null,
      }));
      // Open where a person opens it, so the window keeps it as the chat it shows: that exact task.
      if ((await bot.getAttribute("aria-current")) !== "true") await bot.click();
      const row = view.locator(`[data-testid="task"][data-key="${key}"]`);
      await expect(row, "A1: the new chat's row").toBeVisible({ timeout: MS.connected });
      await row.click();
      await expect
        .poll(async () => [await timesIn(view, question), await timesIn(view, reply)], {
          timeout: MS.connected,
          message: "A1: the exchange on the paired computer, once each",
        })
        .toEqual([1, 1]);
    });
    expect(a1.box, "A1: the real secure-storage box is in use").toBe(1);
    const sealed = sealedRecords(profile.userData);
    expect(sealed.has("other-computer"), "A1: the pairing is kept").toBe(true);
    // The kept view: its sidebar, and the open chat's own record, named by its key.
    const chatFile = `t-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
    const views = [...sealed.keys()].filter((name) => name.startsWith("machine-views/"));
    expect(
      views.some((name) => name.endsWith("/sidebar")),
      "A1: the kept view's sidebar is written",
    ).toBe(true);
    expect(
      views.some((name) => name.endsWith(`/${chatFile}`)),
      "A1: the open chat's kept record is written",
    ).toBe(true);
    for (const [name, bytes] of sealed) {
      const text = bytes.toString("latin1");
      // Sealed: none of the exchange, the bot or the pairing's own fields is in plain form.
      for (const plain of [
        question,
        reply,
        remoteBot,
        '"device"',
        '"token"',
        "keychain-check-studio",
      ])
        expect(
          text.includes(plain),
          `A1: ${name} holds no plain ${plain.startsWith('"') ? "field" : "words"}`,
        ).toBe(false);
      expect(
        statSync(join(profile.userData, name)).mode & 0o077,
        `A1: ${name} is the owner's alone`,
      ).toBe(0);
    }

    marker("A1 sealed: the pairing, the sidebar and the open chat, none in plain form");

    // The paired computer goes away, and stays away until the end.
    await studio.close();
    studio = undefined;

    /** The kept chat, shown at once from the sealed records, with the paired computer away. */
    const keptChat = (label: string) => async (view: Page) => {
      await expect
        .poll(
          async () => {
            const { connection } = (await shownState(view)).state;
            return {
              current: connection.otherComputer?.current === true,
              connected: connection.status === "connected",
              kept: connection.saved?.tasks.includes(key) === true,
            };
          },
          { timeout: MS.connected, message: `${label}: the kept view of the paired computer` },
        )
        .toEqual({ current: true, connected: false, kept: true });
      await expect
        .poll(async () => [await timesIn(view, question), await timesIn(view, reply)], {
          timeout: MS.visible,
          message: `${label}: the kept exchange, once each`,
        })
        .toEqual([1, 1]);
      const { connection } = (await shownState(view)).state;
      const computer = connection.computer ?? "";
      const here = connection.otherComputer?.here ?? "";
      expect(computer, `${label}: named by the paired computer`).toBe(
        connection.otherComputer?.name,
      );
      expect(computer, `${label}: not This Mac's name`).not.toBe(here);
      // The sidebar lists every computer's bots, each once, under its own computer's name: the
      // paired one's offline, This Mac's not. The chat open is the paired computer's.
      for (const [bot, words] of [
        [remoteBot, `${computer}, offline`],
        [control, here],
      ] as const) {
        const row = view.getByTestId("bot-list").getByTestId("bot").filter({ hasText: bot });
        await expect(row, `${label}: one row for the bot on ${words}`).toHaveCount(1);
        await expect(row, `${label}: that bot is listed under ${words}`).toHaveAttribute(
          "aria-label",
          new RegExp(`^${bot}(, .+)?, ${escaped(words)}$`),
          { timeout: MS.connected },
        );
      }
      await expect(
        view.getByRole("region", { name: "Conversation" }).locator(".title-pill"),
        `${label}: the chat open is the paired computer's`,
      ).toHaveAttribute("aria-label", new RegExp(`^${remoteBot}, ${escaped(computer)}, `));
      // In one pane the chat title says it is syncing. In the wide rail the computer's button
      // says it is connecting and gives the time of the last sync.
      const onePane = await view.evaluate(
        (below) => (document.querySelector(".app")?.clientWidth ?? 0) < below,
        ONE_PANE_BELOW,
      );
      if (onePane) {
        const word = view.getByRole("region", { name: "Conversation" }).locator(".title-pill-sync");
        await expect(word, `${label}: Syncing… beside the chat's title`).toHaveText("Syncing…", {
          timeout: MS.visible,
        });
        await expect(word, `${label}: when it last synced`).toHaveAttribute(
          "title",
          /^Last synced /,
        );
      } else {
        const foot = view.getByRole("button", {
          name: new RegExp(
            `^${escaped(computer)}, connecting to ${escaped(computer)}\\. Last synced `,
          ),
        });
        await expect(foot, `${label}: connecting, on the paired computer's button`).toContainText(
          `Connecting to ${computer}…`,
          { timeout: MS.visible },
        );
        await expect(foot, `${label}: when it last synced`).toHaveAttribute(
          "title",
          /^Last synced /,
        );
        await expect(foot.locator(".status-dot"), `${label}: busy`).toHaveAttribute(
          "data-status",
          "busy",
        );
      }
      // The composer takes words, and Enter keeps them: Send waits for the chat to sync.
      const composer = view.getByTestId("composer-input");
      await expect(composer, `${label}: the composer is editable`).toBeEditable();
      const draft = `Draft ${mark}`;
      await composer.fill(draft);
      // Send waits for the chat to sync, and says so.
      const sendButton = view.getByTestId("send");
      await expect(sendButton, `${label}: Send is held`).toBeDisabled();
      await expect(sendButton, `${label}: Send says why it is held`).toHaveAttribute(
        "aria-description",
        "You can send when this chat finishes syncing.",
      );
      await composer.press("Enter");
      await expect(composer, `${label}: Enter keeps the draft`).toHaveValue(draft);
      // Measured on screen here; the paired computer's own record is read at the end.
      expect(await timesInTranscript(view, draft), `${label}: nothing was sent`).toBe(0);
      await composer.fill("");
    };

    // A2: name A, the paired computer away.
    const a2 = await launchProfile(run, "A2", profile, names.a, keptChat("A2"));
    expect(a2.box, "A2: the real secure-storage box is in use").toBe(1);
    marker("A2 offline: the kept chat shown at once, Send held, nothing sent");
    // What B must leave as it is: the sealed records as they are just before it.
    const beforeB = sealedRecords(profile.userData);

    // B: a new name, so another key: nothing sealed under A can be opened.
    const b = await launchProfile(run, "B", profile, names.b, async (view) => {
      await expect
        .poll(
          async () => {
            const { connection } = (await shownState(view)).state;
            return {
              status: connection.status,
              paired: connection.otherComputer !== undefined,
              kept: connection.saved !== undefined,
            };
          },
          {
            timeout: MS.connected,
            message: "B: This Mac, with no paired computer and nothing kept",
          },
        )
        .toEqual({ status: "connected", paired: false, kept: false });
      await expect(
        view.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${control}(,|$)`) }),
        "B: the local control is listed",
      ).toBeVisible({ timeout: MS.connected });
      const body = await view.locator("body").innerText();
      for (const plain of [question, reply, remoteBot, "keychain-check-studio"])
        expect(body.includes(plain), "B: nothing of the paired computer is shown").toBe(false);
      // With no saved view, the rail never gives a last sync time, whatever the connection stage.
      // In one pane the chat title has no syncing label either.
      expect(body.includes("Syncing…"), "B: nothing says it syncs").toBe(false);
      await expect(
        view.getByRole("button", { name: /\. Last synced / }),
        "B: no computer's button gives a last sync time",
      ).toHaveCount(0);
      await expect(
        view.locator(".title-pill-sync"),
        "B: no chat's title says it syncs",
      ).toHaveCount(0);
      // No wait for a computer it can't open, and no prompt to reconnect one.
      await expect(view.getByTestId("saved-wait"), "B: no wait for a paired computer").toHaveCount(
        0,
      );
      await expect(
        view.getByRole("button", { name: /^(Try now|Reconnect|Connect again|Retry .+)$/ }),
        "B: no prompt to reconnect a paired computer",
      ).toHaveCount(0);
    });
    expect(b.box, "B: the real secure-storage box is in use").toBe(1);
    const after = sealedRecords(profile.userData);
    expect([...after.keys()].sort(), "B: the sealed records are all still there").toEqual(
      [...beforeB.keys()].sort(),
    );
    for (const [name, bytes] of beforeB)
      expect(after.get(name)!.equals(bytes), `B: ${name} is left as it was`).toBe(true);
    // Two names, two keys: each name has its own item, read by its metadata alone, never its value.
    for (const [label, hex] of [
      ["A", names.a],
      ["B", names.b],
    ] as const)
      expect(
        keychainHolds(items(hex).service, items(hex).account),
        `name ${label}'s own item, made when its key was first used`,
      ).toBe(true);
    marker("B another key: nothing of the paired computer, This Mac shown, records unchanged");

    // A3: name A again, the paired computer still away: the same kept chat.
    const a3 = await launchProfile(run, "A3", profile, names.a, keptChat("A3"));
    expect(a3.box, "A3: the real secure-storage box is in use").toBe(1);
    marker("A3 name A again: the same kept chat reopened");

    // No turn was sent while it was away: the paired computer's own record, opened again,
    // holds the one exchange and no other message.
    studio = await pairedComputer(studioHome, secret, reply);
    const owner = studio.owner;
    owner.follow(key);
    await expect
      .poll(() => (owner.record(key)?.task ? "read" : "waiting"), {
        timeout: MS.connected,
        message: "the paired computer's record of the chat is read",
      })
      .toBe("read");
    const record = owner.record(key)!;
    expect(
      record.messages.map((message) => [message.role, message.text]),
      "the paired computer's record: the one exchange, nothing more",
    ).toEqual([
      ["person", question],
      ["bot", reply],
    ]);
    expect(
      record.turns.map((turn) => turn.status),
      "the paired computer's record: one finished turn, and nothing waiting",
    ).toEqual(["finished"]);
    owner.unfollow(key);
    marker("record: one exchange and one finished turn on the paired computer");
  } finally {
    problems = [];
    await studio?.close().catch(() => problems.push("the paired computer did not close"));
    // Only this run's own items, by their exact names, in the throwaway keychain; then checked
    // gone by their metadata.
    for (const [label, hex] of [
      ["A", names.a],
      ["B", names.b],
    ] as const) {
      const { service, account } = items(hex);
      spawnSync(
        "security",
        ["delete-generic-password", "-s", service, "-a", account, KEYCHAIN_PATH],
        { timeout: MS.security },
      );
      try {
        if (keychainHolds(service, account)) problems.push(`name ${label}'s item is still there`);
      } catch {
        problems.push(`name ${label}'s item could not be checked`);
      }
    }
    // A helper still using the profile keeps it: it is removed only once nothing uses it.
    if (processesUsing(profile.userData).length > 0)
      problems.push("a helper still uses the profile, which is kept");
    else rmSync(parent, { recursive: true, force: true });
    marker(problems.length === 0 ? "cleanup: done" : `cleanup: ${problems.length} problem(s)`);
  }
  // Reached only when every step passed: a clean-up that failed fails that run. After a failure,
  // the failure is the error, and the marker above says the clean-up's problems.
  if (problems.length > 0) throw new Error(`clean-up: ${problems.join("; ")}`);
});
