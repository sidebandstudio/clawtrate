// Electron's safeStorage on Windows across a restart, natively: a value one windowless Electron
// process seals through the public async calls the app's box makes (`safeStorageBox`) opens in the
// next process on the same profile, after a normal quit. With that box, the app's own stores keep
// two computers paired by code, a machine and each computer's saved view through restarts, and a
// removal keeps the others. With one of two made-up computers removed, no list or view the
// profile's key opens names it, and the other keeps its session, engine id and view, read again by
// two more launches. The lists' files copied alone into a fresh profile, which makes a key
// of its own, stay locked and unchanged there; copied with the profile's `Local State`, where that
// key is kept, the same Windows account opens them. A process stopped just after saving, on a
// profile whose key a normal quit kept, leaves what it saved to reopen. On a fresh profile the
// first process's key may not be on disk yet: the check reads whether `Local State`, or the
// temporary file Chromium puts in its place when it is missing, holds it, and requires the lists
// to reopen if it does, or to stay sealed, kept aside unchanged when computers are paired again,
// if it doesn't. A removal while another program holds the computers' file isn't
// said to be kept, leaves the old file, and lands when tried again once that program lets go.
// Every value is random and made for this run, no file holds a token or a view's words in plain
// text, the key's value is never read out, and every folder the processes are given (profile,
// home, temporary and crash folders) is inside one this run makes and removes. Nothing connects to
// anything. It runs only on Windows where the binary is installed
// (`node -e "require('electron')"` in apps/desktop), and CLAWTRATE_WINDOWS_SAFE_STORAGE_TESTS=1
// requires it.

import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KeptMachine } from "../src/host/machines.ts";
import type { KeptComputer } from "../src/host/other-computer.ts";
import { pairingId } from "../src/host/saved-view.ts";

const DESKTOP = resolve(import.meta.dirname, "..");
const PREFIX = "clawtrate-restart-";

/** The development Electron binary, read from its package without downloading anything. */
function electronBinary(): string | null {
  try {
    const dir = dirname(
      createRequire(join(DESKTOP, "package.json")).resolve("electron/package.json"),
    );
    const path = join(dir, "dist", readFileSync(join(dir, "path.txt"), "utf8").trim());
    return existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

const electron = process.platform === "win32" ? electronBinary() : null;

const POWERSHELL = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

it.runIf(process.env.CLAWTRATE_WINDOWS_SAFE_STORAGE_TESTS === "1")(
  "finds the development Electron binary on Windows",
  () => {
    expect(process.platform).toBe("win32");
    expect(electron).not.toBeNull();
  },
);

// One step, as Electron's main script: no window, its outcome in a file, then a normal quit. Only
// the interruption step waits to be stopped instead. Electron shows an uncaught error in a dialog
// unless the app handles it, so it does, and exits. A stores step loads the app's own box and
// stores from their sources (Electron's Node strips the types), as the main process makes them,
// and hands back digests, never a token or a view's words.
const PROBE = String.raw`
const { app, safeStorage } = require("electron");
const { createHash } = require("node:crypto");
const { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join, relative, sep } = require("node:path");
const { pathToFileURL } = require("node:url");
const { isDeepStrictEqual } = require("node:util");
const jobPath = process.argv[process.argv.length - 1];
let done = false;
function end(result) {
  if (done) return;
  done = true;
  try {
    writeFileSync(jobPath + ".result", JSON.stringify(result));
  } finally {
    if (result.failed === undefined) app.quit();
    else app.exit(1);
  }
}
const failed = (error) => end({ failed: String((error && error.name) || error) });
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
const digest = (text) => createHash("sha256").update(text).digest("hex");
const load = (path) => import(pathToFileURL(path).href);
/** A computer's engine as a window last saw it: its bot and that bot's one task. */
function seen(initialState, { device, bot, task }) {
  const gatewayId = "engine-" + device;
  const botId = "bot-" + device;
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayId,
      gatewayUrl: "wss://computer.invalid/ws",
    },
    discovery: { ...initialState.discovery, botsRead: { gatewayId, target: 1, connectedAt: 1 } },
    bots: [
      { id: botId, name: bot, emoji: null, avatarUrl: null, theme: null, model: null, isDefault: false },
    ],
    tasksByBot: {
      [botId]: [
        {
          key: "task-" + device,
          botId,
          sessionId: null,
          title: task,
          preview: null,
          updatedAt: 1700000000000,
          status: "idle",
          unread: false,
        },
      ],
    },
  };
}
const listed = (list) =>
  list.length === 0 ? null : { ...list[0], ...(list.length > 1 ? { others: list.slice(1) } : {}) };
async function stores(job) {
  const { safeStorageBox } = await load(job.boxModule);
  const { sealedComputerStore } = await load(join(job.hostDir, "other-computer.ts"));
  const { sealedMachineStore } = await load(join(job.hostDir, "machines.ts"));
  const { savedViews } = await load(join(job.hostDir, "saved-view.ts"));
  const { initialState } = await load(job.coreModule);
  const box = safeStorageBox(safeStorage, process.platform);
  if (!(await box.available())) return end({ failed: "unavailable" });
  const paths = {
    computers: join(job.userData, "other-computer"),
    machines: join(job.userData, "machine"),
  };
  const computers = sealedComputerStore(paths.computers, box);
  const machines = sealedMachineStore(paths.machines, box);
  const views = savedViews(join(job.userData, "machine-views"), box, { writeMs: 0 });
  // A launch reads both lists before anything changes them, as the app opens.
  const loaded = await Promise.all([computers.load(), machines.load()]);
  if (job.step === "write" || job.step === "interrupt") {
    const plan = JSON.parse(process.env.CLAWTRATE_TEST_PLAN);
    // A plan without machines leaves their list as it is, unwritten, as pairing a computer does.
    const saved = await Promise.all([
      computers.save(listed(plan.computers)),
      plan.machines === null || machines.save(listed(plan.machines)),
    ]);
    if (!saved.every(Boolean)) return end({ failed: "not saved" });
    for (const view of plan.views)
      views.keep({ kind: "computer", device: view.device }, seen(initialState, view), null);
    for (const device of plan.forget) await views.forget({ kind: "computer", device });
    await views.flush();
    if (job.step === "interrupt") {
      // Both lists written. No reads or normal shutdown before the parent stops this process.
      setTimeout(() => end({ failed: "not interrupted" }), 65000);
      writeFileSync(jobPath + ".saved", "");
      return;
    }
  }
  // Each list as the store loads it, checked against the file itself: a null load alone doesn't
  // prove it was locked, and what loads must be what the system box unsealed from that file.
  const read = async (kept, path) => {
    if (!existsSync(path)) return kept === null ? "absent" : "unexpected";
    const text = await box.decrypt(readFileSync(path)).catch(() => null);
    if (text === null) return kept === null ? "locked" : "unexpected";
    if (kept === null || !isDeepStrictEqual(JSON.parse(text), kept)) return "invalid";
    const { others = [], ...first } = kept;
    return [first, ...others].map((each) => ({
      id: each.device.id,
      token: digest(each.device.token),
      current: each.current,
      ...(each.engineId === undefined ? {} : { engine: digest(each.engineId) }),
    }));
  };
  if (job.step === "held") {
    // A removal while another program holds the computers' file open: what the store answers, and
    // the file as it is then. It says it tried, then waits (a bounded time) to be told the program
    // has ended, and tries the same removal again in the same run.
    const kept = listed(JSON.parse(process.env.CLAWTRATE_TEST_PLAN).computers);
    const remove = () => computers.save(kept).catch((error) => String(error.code));
    const first = await remove();
    const held = {
      computers: await read(await computers.load(), paths.computers),
      file: digest(readFileSync(paths.computers)),
    };
    writeFileSync(process.env.CLAWTRATE_HOLD_TRIED, "");
    const until = Date.now() + 30000;
    while (!existsSync(process.env.CLAWTRATE_HOLD_RELEASED)) {
      if (Date.now() > until) return end({ failed: "not released" });
      await new Promise((go) => setTimeout(go, 5));
    }
    return end({
      first,
      held,
      retried: await remove(),
      computers: await read(await computers.load(), paths.computers),
      machines: await read(await machines.load(), paths.machines),
    });
  }
  const sidebars = {};
  for (const device of job.devices) {
    const view = await views.load({ kind: "computer", device }, "sidebar");
    sidebars[device] =
      view === null
        ? null
        : {
            bots: view.bots.map((bot) => digest(bot.name)),
            tasks: Object.values(view.tasksByBot)
              .flat()
              .map((task) => digest(task.title)),
          };
  }
  const [keptComputers, keptMachines] =
    job.step === "read" ? loaded : await Promise.all([computers.load(), machines.load()]);
  end({
    computers: await read(keptComputers, paths.computers),
    machines: await read(keptMachines, paths.machines),
    views: sidebars,
    ...(job.forgotten && { sealed: await sealedFiles(box, job.userData, job.forgotten) }),
  });
}
/**
 * Each file of the app's lists and views the box opens, by its path in the profile, and whether
 * any text in it is one of the values hashed in forgotten. Chromium's own files are left alone.
 */
async function sealedFiles(box, userData, forgotten) {
  const found = {};
  const walk = async (path) => {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error("a link in the profile");
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) await walk(join(path, name));
      return;
    }
    const text = await box.decrypt(readFileSync(path)).catch(() => null);
    if (text === null) return;
    const texts = [];
    const collect = (value) => {
      if (typeof value === "string") texts.push(value);
      else if (value !== null && typeof value === "object") Object.values(value).forEach(collect);
    };
    try {
      collect(JSON.parse(text));
    } catch {
      texts.push(text);
    }
    found[relative(userData, path).split(sep).join("/")] = texts.some((each) =>
      forgotten.includes(digest(each)),
    );
  };
  for (const name of readdirSync(userData).sort())
    if (/^(other-computer|machine)/.test(name)) await walk(join(userData, name));
  return found;
}
async function run(job) {
  if (job.hostDir) return stores(job);
  const available = await safeStorage.isAsyncEncryptionAvailable();
  if (job.step === "seal") {
    if (available) writeFileSync(job.sealed, await safeStorage.encryptStringAsync(job.marker));
    return end({ available });
  }
  const opened = await safeStorage.decryptStringAsync(readFileSync(job.sealed)).then(
    ({ result }) => createHash("sha256").update(result).digest("hex"),
    () => null,
  );
  end({ available, opened });
}
try {
  const job = JSON.parse(readFileSync(jobPath, "utf8"));
  app.setPath("userData", job.userData);
  app.setPath("crashDumps", job.crashDumps);
  app.disableHardwareAcceleration();
  app.whenReady().then(() => run(job), failed);
} catch (error) {
  failed(error);
}
`;

/** Each file under `path`, refusing any link or junction: the plaintext check and cleanup stay inside. */
function visitFiles(path: string, visit: (file: string) => void): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error(`a link or junction in this run's folder: ${path}`);
  if (stat.isDirectory()) for (const name of readdirSync(path)) visitFiles(join(path, name), visit);
  else visit(path);
}

/** Removes this run's folder, refusing one it didn't make and any link or junction inside it. */
function removeOwned(dir: string): void {
  if (
    dirname(dir) !== realpathSync(tmpdir()) ||
    !basename(dir).startsWith(PREFIX) ||
    realpathSync(dir) !== dir
  )
    throw new Error(`not this run's folder: ${dir}`);
  visitFiles(dir, () => {});
  // A scanner or a helper can hold a file a moment longer: Node retries a busy or refused removal.
  rmSync(dir, { recursive: true, maxRetries: 5 });
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

type Profile = { paths: { userData: string; crashDumps: string }; env: NodeJS.ProcessEnv };

/** A computer's saved view as the plan keeps it: its bot's name and its task's title. */
type View = { device: string; bot: string; task: string };
/**
 * What a writer keeps: both lists in order, the views to keep, and the computers whose views go.
 * Null machines leaves their list unwritten.
 */
type Plan = {
  computers: KeptComputer[];
  machines: KeptMachine[] | null;
  views: View[];
  forget: string[];
};

const token = () => randomBytes(32).toString("hex");
const device = () => ({ id: randomUUID(), token: token() });
const marker = (kind: string) => `clawtrate-${kind}-${randomBytes(12).toString("hex")}`;

/** A computer paired by code at an address nothing serves (RFC 2606), and the view kept of it. */
function computer(current: boolean): { kept: KeptComputer; view: View } {
  const kept = { host: "computer.invalid", name: null, device: device(), current };
  return { kept, view: { device: kept.device.id, bot: marker("bot"), task: marker("task") } };
}

/** Each entry of a list as a stores step reads it. */
const entries = (list: (KeptComputer | KeptMachine)[]) =>
  list.map((each) => ({
    id: each.device.id,
    token: sha256(each.device.token),
    current: each.current,
    ...("engineId" in each && each.engineId !== undefined ? { engine: sha256(each.engineId) } : {}),
  }));

/** A view as a stores step reads it. */
const sidebar = ({ bot, task }: View) => ({ bots: [sha256(bot)], tasks: [sha256(task)] });

const RECORDS = ["other-computer", "machine"];
/** Each list's file by a hash of its bytes, none left half written. */
function recordDigests({ paths }: Profile) {
  return RECORDS.map((name) => {
    const file = join(paths.userData, name);
    expect(existsSync(`${file}.next`)).toBe(false);
    const bytes = readFileSync(file);
    expect(bytes.length).toBeGreaterThan(0);
    return sha256(bytes);
  });
}

/** A temporary file Chromium 156 writes `Local State` to on Windows before it replaces the file. */
const LOCAL_STATE_LEFT =
  /^Local State[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;

/**
 * Whether the next launch on the profile reads the key safeStorage seals with on Windows: Electron
 * 45.7.0 keeps it DPAPI-sealed under `os_crypt.encrypted_key` in `Local State`, in its session data
 * folder, which is `userData` here. With no `Local State`, Chromium's next read first puts the
 * newest temporary file a stopped write left in its place (`RestoreMissingFileIfNeeded` in
 * base/files/important_file_writer.cc), so that file is the one read then. A file that isn't
 * whole JSON holds no key for Chromium either. Only whether the key is there; its value is never
 * read out.
 */
function keyKept({ paths }: Profile): boolean {
  let file = join(paths.userData, "Local State");
  if (!existsSync(file)) {
    const left = readdirSync(paths.userData)
      .filter((name) => LOCAL_STATE_LEFT.test(name))
      .map((name) => join(paths.userData, name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (left[0] === undefined) return false;
    file = left[0];
  }
  try {
    const state = JSON.parse(readFileSync(file, "utf8")) as {
      os_crypt?: { encrypted_key?: unknown };
    };
    const key = state.os_crypt?.encrypted_key;
    return typeof key === "string" && key !== "";
  } catch {
    return false;
  }
}

/** The copies the stores moved aside in the profile, each name with a hash of its bytes. */
function copiesAside({ paths }: Profile): Record<string, string> {
  const copies: Record<string, string> = {};
  for (const name of readdirSync(paths.userData).sort())
    if (RECORDS.some((record) => name.startsWith(`${record}.unopened-`)))
      copies[name] = sha256(readFileSync(join(paths.userData, name)));
  return copies;
}

describe.skipIf(!electron)("Electron's safeStorage on Windows across a restart", () => {
  let root: string;
  /** Each running process and its exit, so one left by a failure is ended by its handle. */
  const running = new Map<ChildProcess, Promise<number | null>>();
  /** Numbers each launch's job, so no earlier step's outcome is read as a later one's. */
  let launched = 0;

  beforeAll(() => {
    root = mkdtempSync(join(realpathSync(tmpdir()), PREFIX));
    writeFileSync(join(root, "probe.cjs"), PROBE);
  });

  afterAll(async () => {
    for (const [child, exit] of running) {
      child.kill();
      await exit.catch(() => null);
    }
    if (root) removeOwned(root);
  });

  /** A profile of the case's own in the run's folder, so no key safeStorage made earlier is there. */
  function newProfile(name: string): Profile {
    const profile = join(root, name);
    const home = join(profile, "home");
    const paths = {
      userData: join(profile, "user-data"),
      crashDumps: join(profile, "crash-dumps"),
    };
    const env = {
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
      TEMP: join(profile, "temp"),
      TMP: join(profile, "temp"),
    };
    for (const dir of [paths.userData, paths.crashDumps, env.APPDATA, env.LOCALAPPDATA, env.TEMP])
      mkdirSync(dir, { recursive: true });
    return { paths, env };
  }

  /** Runs one step in its own Electron process on the profile, and reads its outcome. */
  async function launch(
    { paths, env }: Profile,
    job: { step: string } & Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const path = join(root, `${job.step}-${(launched += 1)}.json`);
    writeFileSync(path, JSON.stringify({ ...job, ...paths }));
    const child = spawn(electron!, [join(root, "probe.cjs"), path], {
      cwd: root,
      env,
      stdio: "ignore",
      windowsHide: true,
    });
    const exit = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    running.set(child, exit);
    const interrupt = job.step === "interrupt";
    let stoppedAfterSave = false;
    const watch = interrupt
      ? setInterval(() => {
          if (!stoppedAfterSave && existsSync(`${path}.saved`))
            stoppedAfterSave = child.kill("SIGKILL");
        }, 5)
      : undefined;
    const timer = setTimeout(() => {
      clearInterval(watch);
      child.kill();
    }, 60_000);
    try {
      const code = await exit;
      const outcome = existsSync(`${path}.result`)
        ? (JSON.parse(readFileSync(`${path}.result`, "utf8")) as Record<string, unknown>)
        : {};
      expect(outcome.failed, `${job.step} step`).toBeUndefined();
      if (interrupt) {
        expect(stoppedAfterSave, "stopped the first process after both saves").toBe(true);
        expect(code).not.toBe(0);
      } else expect(code, `${job.step} step`).toBe(0);
      return outcome;
    } finally {
      clearInterval(watch);
      clearTimeout(timer);
      running.delete(child);
    }
  }

  /**
   * Holds `file` open in a Windows PowerShell of its own, sharing it only for reading (.NET's
   * `FileShare.Read`, as most Windows programs open a file), so nothing can replace or delete it,
   * until `tried` is there; then it closes the file and ends. It gets the test's environment with
   * the profile's folders in place of the account's. Once it has ended, every handle of it closed,
   * `released` is made and `ended` answers its exit code and what it said on standard error. Ended
   * by its handle if it runs two minutes.
   */
  async function holdOpen(
    profile: Profile,
    file: string,
    { tried, released }: { tried: string; released: string },
  ) {
    const child = spawn(
      POWERSHELL,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        // .NET calls alone, so no module is looked for or loaded.
        "$ErrorActionPreference='Stop'\n$PSModuleAutoLoadingPreference='None'\n" +
          "$f=[IO.File]::Open($env:CLAWTRATE_HELD,'Open','Read','Read')\n" +
          "[Console]::Out.WriteLine('held')\n" +
          "[Console]::Out.Flush()\n" +
          "$until=[DateTime]::UtcNow.AddSeconds(60)\n" +
          "while (-not [IO.File]::Exists($env:CLAWTRATE_HOLD_TRIED)) {\n" +
          "  if ([DateTime]::UtcNow -gt $until) { throw 'never tried' }\n" +
          "  [Threading.Thread]::Sleep(5)\n" +
          "}\n" +
          "$f.Close()",
      ],
      {
        cwd: root,
        env: { ...process.env, ...profile.env, CLAWTRATE_HELD: file, CLAWTRATE_HOLD_TRIED: tried },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (data: Buffer) => (out += String(data)));
    child.stderr.on("data", (data: Buffer) => (err += String(data)));
    const exit = new Promise<number | null>((resolve) => {
      child.once("error", (error) => {
        err += String(error);
        resolve(null);
      });
      child.once("close", resolve);
    });
    running.set(child, exit);
    const timer = setTimeout(() => child.kill(), 120_000);
    const ended = exit.then((code) => {
      clearTimeout(timer);
      running.delete(child);
      writeFileSync(released, "");
      return { code, err };
    });
    await new Promise<void>((resolve, reject) => {
      const look = () => out.includes("held") && (child.stdout.off("data", look), resolve());
      child.stdout.on("data", look);
      void ended.then(
        () => reject(new Error(`the holder ended before it held the file: ${err}`)),
        reject,
      );
    });
    return { ended };
  }

  // Only a writer gets its plan, through its own environment: no job file, and no later process,
  // has a token. After every step the whole run's folder is checked, job results included.
  const secrets: Buffer[] = [];
  async function storesStep(
    profile: Profile,
    step: "write" | "interrupt" | "read" | "held",
    devices: string[],
    plan?: Plan,
    forgotten?: string[],
  ) {
    if (plan) {
      const words = [
        ...[...plan.computers, ...(plan.machines ?? [])].map((each) => each.device.token),
        ...plan.views.flatMap((view) => [view.bot, view.task]),
      ];
      for (const word of words) {
        const utf16 = Buffer.from(word, "utf16le");
        secrets.push(Buffer.from(word), utf16, Buffer.from(utf16).swap16());
      }
      profile = { ...profile, env: { ...profile.env, CLAWTRATE_TEST_PLAN: JSON.stringify(plan) } };
    }
    const outcome = await launch(profile, {
      step,
      boxModule: join(DESKTOP, "src", "main", "secret-box.ts"),
      hostDir: join(DESKTOP, "src", "host"),
      coreModule: createRequire(join(DESKTOP, "package.json")).resolve("@clawtrate/core"),
      devices,
      ...(forgotten && { forgotten }),
    });
    visitFiles(root, (file) => {
      const bytes = readFileSync(file);
      expect(
        secrets.some((form) => bytes.includes(form)),
        "a token or a view's words in plain text",
      ).toBe(false);
    });
    return outcome;
  }

  it(
    "#654: two computers paired by code, a machine and each computer's view survive restarts, and removing one keeps the others",
    { timeout: 300_000 },
    async () => {
      const profile = newProfile("stores");
      const [a, b, c] = [computer(true), computer(false), computer(false)];
      const machine: KeptMachine = { name: "studio", device: device(), current: false };
      const devices = [a, b, c].map(({ kept }) => kept.device.id);
      const first: Plan = {
        computers: [a.kept, b.kept],
        machines: [machine],
        views: [a.view, b.view],
        forget: [],
      };
      const both = {
        computers: entries(first.computers),
        machines: entries([machine]),
        views: {
          [a.view.device]: sidebar(a.view),
          [b.view.device]: sidebar(b.view),
          [c.view.device]: null,
        },
      };
      expect(await storesStep(profile, "write", devices, first)).toEqual(both);
      const saved = recordDigests(profile);
      // The next process opens the same two, each with its own view, and changes nothing.
      expect(await storesStep(profile, "read", devices)).toEqual(both);
      expect(recordDigests(profile)).toEqual(saved);

      // C added and B removed, with its view: A, C and the machine stay.
      const second: Plan = {
        computers: [a.kept, c.kept],
        machines: [machine],
        views: [a.view, c.view],
        forget: [b.view.device],
      };
      const after = {
        computers: entries(second.computers),
        machines: entries([machine]),
        views: {
          [a.view.device]: sidebar(a.view),
          [b.view.device]: null,
          [c.view.device]: sidebar(c.view),
        },
      };
      expect(await storesStep(profile, "write", devices, second)).toEqual(after);
      expect(await storesStep(profile, "read", devices)).toEqual(after);
    },
  );

  it(
    "#654: one of two computers removed: nothing the profile's key opens names it, through restarts, and the other keeps its own session, engine id and view",
    { timeout: 300_000 },
    async () => {
      const profile = newProfile("stores-forgotten");
      // Two made-up computers, each kept as a pairing by code keeps it, its engine's id included.
      const withEngine = ({ kept, view }: ReturnType<typeof computer>) => ({
        kept: { ...kept, engineId: `engine-${randomUUID()}` },
        view,
      });
      const [a, b] = [withEngine(computer(true)), withEngine(computer(false))];
      const machine: KeptMachine = { name: "studio", device: device(), current: false };
      const devices = [a, b].map(({ kept }) => kept.device.id);
      const first: Plan = {
        computers: [a.kept, b.kept],
        machines: [machine],
        views: [a.view, b.view],
        forget: [],
      };
      // B's session, its engine's id and its view's words, hashed: what no file may hold once B
      // is removed.
      const forgotten = [
        b.kept.device.id,
        b.kept.device.token,
        b.kept.engineId,
        b.view.bot,
        b.view.task,
      ].map(sha256);
      const ownFolder = (each: KeptComputer) =>
        `machine-views/${pairingId({ kind: "computer", device: each.device.id })}/`;
      const both = await storesStep(profile, "write", devices, first, forgotten);
      expect(both).toMatchObject({
        computers: entries(first.computers),
        machines: entries([machine]),
        views: { [a.view.device]: sidebar(a.view), [b.view.device]: sidebar(b.view) },
      });
      // The check finds B while it is kept: in the computers' list and in its own view.
      const before = both.sealed as Record<string, boolean>;
      expect(before["other-computer"]).toBe(true);
      expect(before["machine"]).toBe(false);
      expect(Object.keys(before).some((path) => path.startsWith(ownFolder(b.kept)))).toBe(true);

      // B removed with its view, and A's entry saved again as it was; A's view is the one the
      // first process kept.
      const second: Plan = {
        computers: [a.kept],
        machines: [machine],
        views: [],
        forget: [b.view.device],
      };
      const after = {
        computers: entries([a.kept]),
        machines: entries([machine]),
        views: { [a.view.device]: sidebar(a.view), [b.view.device]: null },
      };
      const { sealed: written, ...removed } = await storesStep(
        profile,
        "write",
        devices,
        second,
        forgotten,
      );
      expect(removed).toEqual(after);
      const saved = recordDigests(profile);
      // Two more launches read the same, and nothing either opens names B.
      for (let launch = 0; launch < 2; launch += 1) {
        const { sealed, ...read } = await storesStep(
          profile,
          "read",
          devices,
          undefined,
          forgotten,
        );
        expect(read).toEqual(after);
        expect(sealed).toEqual(written);
        expect(recordDigests(profile)).toEqual(saved);
      }
      const files = written as Record<string, boolean>;
      expect(Object.values(files).some(Boolean), JSON.stringify(files)).toBe(false);
      expect(Object.keys(files)).toEqual(expect.arrayContaining(["machine", "other-computer"]));
      expect(Object.keys(files).some((path) => path.startsWith(ownFolder(a.kept)))).toBe(true);
      expect(Object.keys(files).some((path) => path.startsWith(ownFolder(b.kept)))).toBe(false);
      expect(copiesAside(profile)).toEqual({});
    },
  );

  it(
    "#654: the lists' files copied alone into a fresh profile stay locked and unchanged there; copied with its Local State, the same account opens them",
    { timeout: 300_000 },
    async () => {
      const donor = newProfile("stores-donor");
      const fresh = newProfile("stores-copy");
      const withKey = newProfile("stores-copy-with-key");
      const [a, b] = [computer(false), computer(true)];
      const machine: KeptMachine = { name: "studio", device: device(), current: false };
      const plan: Plan = {
        computers: [a.kept, b.kept],
        machines: [machine],
        views: [],
        forget: [],
      };
      const opened = {
        computers: entries(plan.computers),
        machines: entries([machine]),
        views: {},
      };
      expect(await storesStep(donor, "write", [], plan)).toEqual(opened);
      expect(keyKept(donor)).toBe(true);
      const saved = recordDigests(donor);
      // The files alone: the fresh profile makes a key of its own, which can't open them.
      for (const name of RECORDS)
        copyFileSync(join(donor.paths.userData, name), join(fresh.paths.userData, name));
      expect(await storesStep(fresh, "read", [])).toEqual({
        computers: "locked",
        machines: "locked",
        views: {},
      });
      expect(recordDigests(fresh)).toEqual(saved);
      // With the donor's Local State, which holds its key sealed for this Windows account, the same
      // account opens the lists: nothing ties them to the profile's folder.
      for (const name of [...RECORDS, "Local State"])
        copyFileSync(join(donor.paths.userData, name), join(withKey.paths.userData, name));
      expect(await storesStep(withKey, "read", [])).toEqual(opened);
      expect(recordDigests(withKey)).toEqual(saved);
      expect(await storesStep(donor, "read", [])).toEqual(opened);
      expect(recordDigests(donor)).toEqual(saved);
    },
  );

  it(
    "#654: on a profile whose key a normal quit kept, a process stopped just after saving A and C without B leaves A, C and the machine to reopen",
    { timeout: 300_000 },
    async () => {
      const profile = newProfile("stores-stopped");
      const [a, b, c] = [computer(true), computer(false), computer(false)];
      const machine: KeptMachine = { name: "studio", device: device(), current: false };
      const devices = [a, b, c].map(({ kept }) => kept.device.id);
      const first: Plan = {
        computers: [a.kept, b.kept],
        machines: [machine],
        views: [a.view, b.view],
        forget: [],
      };
      expect(await storesStep(profile, "write", devices, first)).toEqual({
        computers: entries(first.computers),
        machines: entries([machine]),
        views: {
          [a.view.device]: sidebar(a.view),
          [b.view.device]: sidebar(b.view),
          [c.view.device]: null,
        },
      });
      // The case's premise: a normal quit wrote the profile's key.
      expect(keyKept(profile)).toBe(true);

      // A and C saved, B and its view gone, and the process stopped at once.
      const second: Plan = {
        computers: [a.kept, c.kept],
        machines: [machine],
        views: [a.view, c.view],
        forget: [b.view.device],
      };
      await storesStep(profile, "interrupt", [], second);
      const saved = recordDigests(profile);
      expect(await storesStep(profile, "read", devices)).toEqual({
        computers: entries(second.computers),
        machines: entries([machine]),
        views: {
          [a.view.device]: sidebar(a.view),
          [b.view.device]: null,
          [c.view.device]: sidebar(c.view),
        },
      });
      expect(recordDigests(profile)).toEqual(saved);
      expect(copiesAside(profile)).toEqual({});
    },
  );

  it(
    "#654: a fresh profile stopped just after its first save reopens its lists if its key reached Local State, else keeps them sealed and aside, unchanged, when computers are paired again",
    { timeout: 360_000 },
    async () => {
      const profile = newProfile("stores-fresh-stopped");
      const [a, b] = [computer(true), computer(false)];
      const machine: KeptMachine = { name: "studio", device: device(), current: false };
      const plan: Plan = {
        computers: [a.kept, b.kept],
        machines: [machine],
        views: [],
        forget: [],
      };
      expect(keyKept(profile)).toBe(false);
      await storesStep(profile, "interrupt", [], plan);
      const saved = recordDigests(profile);
      // Looked at before another process runs: whether the stopped one's key reached the disk.
      const kept = keyKept(profile);
      const reopened = await storesStep(profile, "read", []);
      expect(recordDigests(profile)).toEqual(saved);
      // That reader quit normally, so the profile has a key on disk from now on.
      expect(keyKept(profile)).toBe(true);
      if (kept) {
        expect(reopened).toEqual({
          computers: entries(plan.computers),
          machines: entries([machine]),
          views: {},
        });
        console.info(
          "#654 fresh profile stopped after saving: its key was kept, and both lists reopened",
        );
        return;
      }
      // Sealed under a key that is gone: both locked, and reading them changed nothing.
      expect(reopened).toEqual({ computers: "locked", machines: "locked", views: {} });
      // Two computers paired again. The computers' old file moves aside byte for byte; the
      // machines' list, which pairing a computer doesn't write, stays as it was.
      const [c, d] = [computer(true), computer(false)];
      const again: Plan = { computers: [c.kept, d.kept], machines: null, views: [], forget: [] };
      const expected = { computers: entries(again.computers), machines: "locked", views: {} };
      const aside = { "other-computer.unopened-1": saved[0] };
      expect(await storesStep(profile, "write", [], again)).toEqual(expected);
      expect(copiesAside(profile)).toEqual(aside);
      expect(recordDigests(profile)[1]).toBe(saved[1]);
      expect(await storesStep(profile, "read", [])).toEqual(expected);
      expect(copiesAside(profile)).toEqual(aside);
      expect(recordDigests(profile)[1]).toBe(saved[1]);
      console.info(
        "#654 fresh profile stopped after saving: its key was lost; both lists stayed sealed, and the computers' was kept aside",
      );
    },
  );

  it(
    "#654: removing a computer while another program holds the list's file isn't said to be kept, leaves the old file, and lands once it lets go",
    { timeout: 300_000 },
    async () => {
      const profile = newProfile("stores-held");
      const [a, b] = [computer(true), computer(false)];
      const machine: KeptMachine = { name: "studio", device: device(), current: false };
      const pair: Plan = {
        computers: [a.kept, b.kept],
        machines: [machine],
        views: [],
        forget: [],
      };
      const both = { computers: entries(pair.computers), machines: entries([machine]), views: {} };
      expect(await storesStep(profile, "write", [], pair)).toEqual(both);
      const [computersFile, machineFile] = recordDigests(profile);

      // B removed while the list's file is held, and again in the same run once it is let go.
      const folder = dirname(profile.paths.userData);
      const marks = { tried: join(folder, "removal-tried"), released: join(folder, "released") };
      const holder = await holdOpen(profile, join(profile.paths.userData, "other-computer"), marks);
      const removal: Plan = { computers: [a.kept], machines: [], views: [], forget: [] };
      const env = {
        ...profile.env,
        CLAWTRATE_HOLD_TRIED: marks.tried,
        CLAWTRATE_HOLD_RELEASED: marks.released,
      };
      const { first, ...outcome } = await storesStep({ ...profile, env }, "held", [], removal);
      const { code, err } = await holder.ended;
      expect(code, `the holder let go of the file: ${err}`).toBe(0);
      expect(first, "said to be kept while the old file was held").not.toBe(true);
      const after = { computers: entries(removal.computers), machines: entries([machine]) };
      expect(outcome).toEqual({
        held: { computers: entries(pair.computers), file: computersFile },
        retried: true,
        ...after,
      });
      expect(await storesStep(profile, "read", [])).toEqual({ ...after, views: {} });
      const [computersNow, machineNow] = recordDigests(profile);
      expect(computersNow).not.toBe(computersFile);
      expect(machineNow).toBe(machineFile);
      console.info(`#654 held file: the removal answered ${String(first)}, and landed once let go`);
    },
  );

  it(
    "a value one process seals opens in the next on the same profile, after a normal quit",
    { timeout: 150_000 },
    async () => {
      const profile = newProfile("seal");
      const marker = `clawtrate-restart-check-${randomBytes(16).toString("hex")}`;
      const sealed = join(root, "sealed.bin");
      expect(await launch(profile, { step: "seal", marker, sealed })).toEqual({ available: true });
      // What the first process kept is ciphertext, not the marker.
      const bytes = readFileSync(sealed);
      for (const form of [Buffer.from(marker), Buffer.from(marker, "utf16le")])
        expect(bytes.includes(form)).toBe(false);
      expect(await launch(profile, { step: "open", sealed })).toEqual({
        available: true,
        opened: sha256(marker),
      });
    },
  );
});
