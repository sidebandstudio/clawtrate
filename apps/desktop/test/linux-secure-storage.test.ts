// Electron's safeStorage on Linux, natively, on a D-Bus session bus and a gnome-keyring this run
// starts for itself: never the person's bus or keyring. Each step is a windowless Electron process.
// With the keyring unlocked, a person's launch on GNOME seals two computers paired by code, a
// machine and a computer's saved view through the app's box (`safeStorageBox`) and its own stores,
// and the next process, on a new bus and a new run of the keyring over the same files, opens them,
// every file under the keyring's tag. `basic_text`, on a desktop Chromium doesn't know or with
// --password-store=basic, is refused with the keyring on the bus, and nothing is sent to it. A
// keyring backend with no keyring to answer, GNOME's or KWallet, has Chromium seal with its fixed
// password: the box refuses that too, and says so. An automated launch, by the app's own rule
// before ready, passes --password-store=basic and makes no box; even safeStorage asked directly
// then sends nothing to the keyring or KWallet, and the keyring's files stay as they were. The bus
// has no desktop portal, so this says nothing of Chromium's Secret portal key, which the switch
// doesn't turn off: an automated launch never asks safeStorage, so it never asks for that key
// either. Every value is random and made for this run, no file holds a token or a view's words
// in plain text, and every folder the processes are given is inside one this run makes and
// removes. Nothing connects to anything else. It runs only on Linux where the binary is installed
// (`node -e "require('electron')"` in apps/desktop) and dbus-daemon, dbus-send, dbus-monitor and
// gnome-keyring-daemon are found, under a display (`xvfb-run -a`), and
// CLAWTRATE_LINUX_SAFE_STORAGE_TESTS=1 requires it.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KeptMachine } from "../src/host/machines.ts";
import type { KeptComputer } from "../src/host/other-computer.ts";
import { SAVED_VERSION } from "../src/host/saved-view.ts";

const DESKTOP = resolve(import.meta.dirname, "..");
const PREFIX = "clawtrate-keyring-";
const ON = process.env.CLAWTRATE_LINUX_SAFE_STORAGE_TESTS === "1";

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

/** A program on the PATH, or null. */
function program(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(":").filter(Boolean)) {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

const electron = process.platform === "linux" ? electronBinary() : null;
const PROGRAMS = {
  daemon: program("dbus-daemon"),
  send: program("dbus-send"),
  monitor: program("dbus-monitor"),
  keyring: program("gnome-keyring-daemon"),
};
const DISPLAY = process.env.DISPLAY ?? "";
const READY = electron !== null && Object.values(PROGRAMS).every(Boolean) && DISPLAY !== "";

it.runIf(ON)(
  "#6985: finds the development Electron binary, a display, D-Bus and gnome-keyring on Linux",
  () => {
    expect(process.platform).toBe("linux");
    expect(electron).not.toBeNull();
    expect(DISPLAY, "a display: run it under xvfb-run -a").not.toBe("");
    for (const [name, path] of Object.entries(PROGRAMS)) expect(path, name).not.toBeNull();
  },
);

// One step, as Electron's main script: no window, its outcome in a file, then a normal quit.
// Electron shows an uncaught error in a dialog unless the app handles it, so it does, and exits.
// It loads the app's own box, launch rules and stores from their sources (Electron's Node strips
// the types), and hands back digests, never a token or a view's words. Its app name is the case's
// own, so even a keyring that wasn't this run's would never be asked for a person's Clawtrate key.
const PROBE = String.raw`
const { app, safeStorage } = require("electron");
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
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
const failed = (error) => end({ failed: String((error && (error.stack || error.name)) || error) });
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
const digest = (text) => createHash("sha256").update(text).digest("hex");
const load = (path) => import(pathToFileURL(path).href);
const tagOf = (data) => Buffer.from(data).subarray(0, 3).toString("latin1");
const listed = (list) =>
  list.length === 0 ? null : { ...list[0], ...(list.length > 1 ? { others: list.slice(1) } : {}) };
const entries = (kept) => {
  if (kept === null) return null;
  const { others = [], ...first } = kept;
  return [first, ...others].map((each) => ({ id: each.device.id, token: digest(each.device.token) }));
};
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
/** Chromium's own answer, past the box: whether it seals, and under which tag. */
async function raw() {
  const available = await safeStorage.isAsyncEncryptionAvailable();
  return { available, tag: tagOf(await safeStorage.encryptStringAsync("clawtrate")) };
}
/** A person's launch: the box main makes, and the app's stores over it. */
async function person(job) {
  const { safeStorageBox } = await load(job.boxModule);
  const { sealedComputerStore } = await load(join(job.hostDir, "other-computer.ts"));
  const { sealedMachineStore } = await load(join(job.hostDir, "machines.ts"));
  const { savedViews } = await load(join(job.hostDir, "saved-view.ts"));
  const { initialState } = await load(job.coreModule);
  const backend = safeStorage.getSelectedStorageBackend();
  const box = safeStorageBox(safeStorage, process.platform);
  const told = [];
  box.follow(() => told.push(box.noKeyring()));
  const before = box.noKeyring();
  const available = await box.available();
  const computers = sealedComputerStore(join(job.userData, "other-computer"), box);
  const machines = sealedMachineStore(join(job.userData, "machine"), box);
  const views = savedViews(join(job.userData, "machine-views"), box, { writeMs: 0 });
  const result = { backend, available, noKeyring: [before, box.noKeyring()], told };
  // A launch reads both lists before anything changes them, as the app opens.
  const loaded = await Promise.all([computers.load(), machines.load()]);
  if (job.plan) {
    const plan = JSON.parse(process.env.CLAWTRATE_TEST_PLAN);
    result.saved = await Promise.all([
      computers.save(listed(plan.computers)),
      machines.save(listed(plan.machines)),
    ]);
    for (const view of plan.views)
      views.keep({ kind: "computer", device: view.device }, seen(initialState, view), null);
    await views.flush();
  } else {
    const sidebars = {};
    for (const device of job.devices) {
      const view = await views.load({ kind: "computer", device }, "sidebar");
      sidebars[device] =
        view === null
          ? null
          : {
              bots: view.bots.map((bot) => digest(bot.name)),
              tasks: Object.values(view.tasksByBot).flat().map((task) => digest(task.title)),
            };
    }
    result.read = { computers: entries(loaded[0]), machines: entries(loaded[1]), views: sidebars };
  }
  if (job.raw) result.raw = await raw();
  return end(result);
}
/** An automated launch: the app's own rules, the switch already passed before ready. */
async function automated(job, launch, passwordStore) {
  const { usesSecureStorage } = require(job.boxModule);
  end({
    kind: launch.kind,
    passwordStore,
    box: usesSecureStorage(launch, process.platform, null),
    backend: safeStorage.getSelectedStorageBackend(),
    raw: await raw(),
  });
}
try {
  const job = JSON.parse(readFileSync(jobPath, "utf8"));
  app.setName(job.name);
  app.setPath("userData", job.userData);
  app.setPath("crashDumps", job.crashDumps);
  app.disableHardwareAcceleration();
  if (job.step === "automated") {
    // As the main process does, at the top of its script: which launch this is, and the switch
    // that keeps Chromium's key off the keyring, appended before ready.
    const { PASSWORD_STORE_SWITCH, passwordStoreFor } = require(job.boxModule);
    const { resolveSetupLaunch } = require(job.sandboxModule);
    const launch = resolveSetupLaunch({
      packaged: app.isPackaged,
      env: process.env,
      switches: (name) => app.commandLine.hasSwitch(name),
      switchValue: (name) => app.commandLine.getSwitchValue(name),
      context: { platform: process.platform, home: process.env.HOME, uid: process.getuid() },
    });
    const passwordStore = passwordStoreFor(launch, process.platform);
    if (passwordStore) app.commandLine.appendSwitch(PASSWORD_STORE_SWITCH, passwordStore);
    app.whenReady().then(() => automated(job, launch, passwordStore), failed);
  } else app.whenReady().then(() => person(job), failed);
} catch (error) {
  failed(error);
}
`;

/** What a message to the keyring, KWallet or a desktop's Secret portal names on the bus. */
const KEYRING_NAMES = [
  "org.freedesktop.secrets",
  "org.freedesktop.Secret.",
  "org.kde.kwalletd",
  "org.kde.KWallet",
  "org.freedesktop.portal.Secret",
  "org.freedesktop.impl.portal.Secret",
];

/** Each file under `path`, refusing any link: the plaintext check and cleanup stay inside. */
function visitFiles(path: string, visit: (file: string) => void): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error(`a link in this run's folder: ${path}`);
  if (stat.isDirectory()) for (const name of readdirSync(path)) visitFiles(join(path, name), visit);
  else if (stat.isFile()) visit(path);
}

/** Removes this run's folder, refusing one it didn't make and any link inside it. */
function removeOwned(dir: string): void {
  if (
    dirname(dir) !== realpathSync(tmpdir()) ||
    !basename(dir).startsWith(PREFIX) ||
    realpathSync(dir) !== dir
  )
    throw new Error(`not this run's folder: ${dir}`);
  visitFiles(dir, () => {});
  rmSync(dir, { recursive: true, maxRetries: 5 });
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const token = () => randomBytes(32).toString("hex");
const device = () => ({ id: randomUUID(), token: token() });
const marker = (kind: string) => `clawtrate-${kind}-${randomBytes(12).toString("hex")}`;

/** A computer's saved view as the plan keeps it: its bot's name and its task's title. */
type View = { device: string; bot: string; task: string };
type Plan = { computers: KeptComputer[]; machines: KeptMachine[]; views: View[] };

/** A computer paired by code at an address nothing serves (RFC 2606), and the view kept of it. */
function computer(current: boolean): { kept: KeptComputer; view: View } {
  const kept = { host: "computer.invalid", name: null, device: device(), current };
  return { kept, view: { device: kept.device.id, bot: marker("bot"), task: marker("task") } };
}

const entries = (list: (KeptComputer | KeptMachine)[]) =>
  list.map((each) => ({ id: each.device.id, token: sha256(each.device.token) }));
const sidebar = ({ bot, task }: View) => ({ bots: [sha256(bot)], tasks: [sha256(task)] });

/**
 * One case's folders: the home, the XDG folders, the app's data folder and its crash folder; and
 * the app name its launches run under, a check's own, so the key they keep in a keyring is too.
 */
type Profile = {
  dir: string;
  name: string;
  userData: string;
  crashDumps: string;
  keyrings: string;
  env: Record<string, string>;
};

/** A D-Bus session bus of the run's own, a keyring on it or none, and what it was told. */
type Session = {
  env: Record<string, string>;
  /** Every message on the bus while it was watched. */
  heard(): string;
  stop(): Promise<void>;
};

const RECORDS = ["other-computer", "machine", "machine-views"];

describe.runIf(ON && READY)(
  "#6985: Electron's safeStorage on a Linux keyring of the run's own",
  () => {
    let root: string;
    /**
     * Where the buses listen, and each profile's runtime folder, where gnome-keyring listens. A
     * socket's path holds at most 107 bytes, which a long TMPDIR would pass under the run's folder,
     * so the sockets get a short folder of their own in /tmp.
     */
    let sockets: string;
    /** Each running process and its exit, so one left by a failure is ended by its handle. */
    const running = new Map<ChildProcess, Promise<unknown>>();
    let launched = 0;
    let sessions = 0;
    /** What no file in the run's folder may hold: each token and each view's words, as bytes. */
    const secrets: Buffer[] = [];

    beforeAll(() => {
      root = mkdtempSync(join(realpathSync(tmpdir()), PREFIX));
      sockets = mkdtempSync(join("/tmp", "ctb-"));
      writeFileSync(join(root, "probe.cjs"), PROBE);
    });

    afterAll(async () => {
      for (const [child, exit] of running) {
        child.kill("SIGKILL");
        await exit.catch(() => null);
      }
      if (root) removeOwned(root);
      if (sockets?.startsWith("/tmp/ctb-")) rmSync(sockets, { recursive: true, maxRetries: 5 });
    });

    /** Starts `file` with `args` as a child of this run, kept until it ends. */
    function start(file: string, args: string[], env: Record<string, string>) {
      const child = spawn(file, args, { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
      // Read always, so no pipe fills and holds the program; who needs the words listens too.
      child.stdout!.on("data", () => {});
      child.stderr!.on("data", () => {});
      const exit = new Promise<number | null>((done) => {
        child.once("error", () => done(null));
        child.once("exit", (code) => done(code));
      });
      running.set(child, exit);
      void exit.then(() => running.delete(child));
      return { child, exit };
    }

    /** Ends a child of this run by its handle, and waits for it to be gone. */
    async function stopChild({ child, exit }: ReturnType<typeof start>) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await exit;
      clearTimeout(timer);
    }

    function newProfile(name: string): Profile {
      const dir = join(root, name);
      const at = (each: string) => join(dir, each);
      for (const each of ["home", "config", "data", "cache", "state", "temp", "user-data", "crash"])
        mkdirSync(at(each), { recursive: true });
      // Where gnome-keyring makes its control socket, so in the short folder too.
      const runtime = join(sockets, name);
      mkdirSync(runtime, { mode: 0o700 });
      return {
        dir,
        name: `Clawtrate Check ${randomBytes(8).toString("hex")}`,
        userData: at("user-data"),
        crashDumps: at("crash"),
        keyrings: join(at("data"), "keyrings"),
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          DISPLAY,
          ...(process.env.XAUTHORITY && { XAUTHORITY: process.env.XAUTHORITY }),
          HOME: at("home"),
          XDG_CONFIG_HOME: at("config"),
          XDG_DATA_HOME: at("data"),
          XDG_CACHE_HOME: at("cache"),
          XDG_STATE_HOME: at("state"),
          XDG_RUNTIME_DIR: runtime,
          TMPDIR: at("temp"),
        },
      };
    }

    /**
     * A session bus with no services to start (no folders of them in its configuration), and on
     * it, unlocked with `password`, a gnome-keyring over the profile's keyring folder; with no
     * password, none. `desktop` is what the processes on it are told the desktop is. Every message
     * on the bus is heard from the moment it returns.
     */
    async function newSession(
      profile: Profile,
      { password, desktop }: { password: string | null; desktop: Record<string, string> },
    ): Promise<Session> {
      const dir = join(profile.dir, `s${(sessions += 1)}`);
      mkdirSync(dir, { mode: 0o700 });
      const socket = join(sockets, `bus${sessions}`);
      const config = join(dir, "bus.conf");
      writeFileSync(
        config,
        `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:path=${socket}</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`,
      );
      const children: ReturnType<typeof start>[] = [];
      const stop = async () => {
        for (const each of children.reverse()) await stopChild(each);
      };
      try {
        const bus = start(
          PROGRAMS.daemon!,
          ["--config-file", config, "--nofork", "--print-address=1"],
          profile.env,
        );
        children.push(bus);
        let printed = "";
        const address = await new Promise<string>((found, failed) => {
          const timer = setTimeout(() => failed(new Error("the bus gave no address")), 10_000);
          bus.child.stdout!.on("data", (data: Buffer) => {
            printed += String(data);
            if (printed.includes("\n")) {
              clearTimeout(timer);
              found(printed.split("\n")[0]!.trim());
            }
          });
        });
        expect(address.startsWith(`unix:path=${socket}`)).toBe(true);
        const env = { ...profile.env, ...desktop, DBUS_SESSION_BUS_ADDRESS: address };
        if (password !== null) {
          const keyring = start(
            PROGRAMS.keyring!,
            ["--foreground", "--unlock", "--components=secrets"],
            env,
          );
          children.push(keyring);
          keyring.child.stdin!.end(password);
          const owned = async () => {
            const { stdout } = await promisify(execFile)(
              PROGRAMS.send!,
              [
                `--bus=${address}`,
                "--print-reply",
                "--dest=org.freedesktop.DBus",
                "/org/freedesktop/DBus",
                "org.freedesktop.DBus.NameHasOwner",
                "string:org.freedesktop.secrets",
              ],
              { env, timeout: 5_000 },
            );
            return stdout.includes("boolean true");
          };
          const until = Date.now() + 15_000;
          while (!(await owned())) {
            if (Date.now() > until) throw new Error("the keyring never answered on the bus");
            await new Promise((go) => setTimeout(go, 50));
          }
        }
        const monitor = start(PROGRAMS.monitor!, ["--address", address], env);
        children.push(monitor);
        let heard = "";
        monitor.child.stdout!.on("data", (data: Buffer) => (heard += String(data)));
        // Watching once it has said it is: its own first message on the bus.
        const until = Date.now() + 10_000;
        while (heard === "") {
          if (Date.now() > until) throw new Error("the bus monitor never started");
          await new Promise((go) => setTimeout(go, 20));
        }
        return { env, heard: () => heard, stop };
      } catch (error) {
        await stop();
        throw error;
      }
    }

    /** Runs one step in its own Electron process on the session, and reads its outcome. */
    async function launch(
      profile: Profile,
      session: Session,
      job: { step: string } & Record<string, unknown>,
      { args = [], env = {} }: { args?: string[]; env?: Record<string, string> } = {},
    ): Promise<Record<string, unknown>> {
      const path = join(root, `${job.step}-${(launched += 1)}.json`);
      writeFileSync(
        path,
        JSON.stringify({
          name: profile.name,
          userData: profile.userData,
          crashDumps: profile.crashDumps,
          boxModule: join(DESKTOP, "src", "main", "secret-box.ts"),
          sandboxModule: join(DESKTOP, "src", "setup", "sandbox.ts"),
          hostDir: join(DESKTOP, "src", "host"),
          coreModule: createRequire(join(DESKTOP, "package.json")).resolve("@clawtrate/core"),
          ...job,
        }),
      );
      const run = start(electron!, [...args, join(root, "probe.cjs"), path], {
        ...session.env,
        ...env,
      });
      let said = "";
      run.child.stderr!.on("data", (data: Buffer) => (said = (said + String(data)).slice(-4_000)));
      const timer = setTimeout(() => run.child.kill("SIGKILL"), 60_000);
      try {
        const code = await run.exit;
        const outcome = existsSync(`${path}.result`)
          ? (JSON.parse(readFileSync(`${path}.result`, "utf8")) as Record<string, unknown>)
          : {};
        expect(outcome.failed, `${job.step} step: ${said}`).toBeUndefined();
        expect(code, `${job.step} step: ${said}`).toBe(0);
        return outcome;
      } finally {
        clearTimeout(timer);
      }
    }

    /** A person's launch with a plan of what to keep: only its environment carries the plan. */
    function withPlan(plan: Plan): Record<string, string> {
      const words = [
        ...[...plan.computers, ...plan.machines].map((each) => each.device.token),
        ...plan.views.flatMap((view) => [view.bot, view.task]),
      ];
      for (const word of words) secrets.push(Buffer.from(word));
      return { CLAWTRATE_TEST_PLAN: JSON.stringify(plan) };
    }

    /**
     * Each file of the app's lists and views in the profile, copies and removals beside them
     * included: every file under a name that starts with one of theirs. Chromium's own are left out.
     */
    function records(profile: Profile): string[] {
      const found: string[] = [];
      for (const name of readdirSync(profile.userData))
        if (RECORDS.some((record) => name.startsWith(record)))
          visitFiles(join(profile.userData, name), (file) => found.push(file));
      return found.sort();
    }

    /** The keyring's files by a hash of each, as the keyring daemon keeps them. */
    function keyringFiles(profile: Profile): Record<string, string> {
      const files: Record<string, string> = {};
      if (existsSync(profile.keyrings))
        for (const name of readdirSync(profile.keyrings).sort())
          files[name] = sha256(readFileSync(join(profile.keyrings, name)));
      return files;
    }

    /** The lines of what the bus carried that name the keyring, KWallet or the Secret portal. */
    const keyringTraffic = (session: Session) =>
      session
        .heard()
        .split("\n")
        .filter((line) => KEYRING_NAMES.some((name) => line.includes(name)));

    /** After each case: no file in the run's folder holds a token or a view's words in plain text. */
    function nothingPlain() {
      visitFiles(root, (file) => {
        const bytes = readFileSync(file);
        expect(
          secrets.some((each) => bytes.includes(each)),
          "a token or a view's words in plain text",
        ).toBe(false);
      });
    }

    const GNOME = { XDG_CURRENT_DESKTOP: "GNOME" };

    it(
      "#6985: with an unlocked keyring, two computers paired by code, a machine and a computer's view sealed in one launch open in the next, on a new bus and a new run of the keyring over the same files, every file under the keyring's tag",
      { timeout: 120_000 },
      async () => {
        const profile = newProfile("keyring");
        const password = randomBytes(24).toString("hex");
        const [a, b, c] = [computer(true), computer(false), computer(false)];
        const machine: KeptMachine = { name: "studio", device: device(), current: false };
        const plan: Plan = {
          computers: [a.kept, b.kept],
          machines: [machine],
          views: [a.view, b.view],
        };
        const devices = [a, b, c].map(({ kept }) => kept.device.id);

        const first = await newSession(profile, { password, desktop: GNOME });
        const empty = keyringFiles(profile);
        const wrote = await launch(
          profile,
          first,
          { step: "write", plan: true, devices },
          {
            env: withPlan(plan),
          },
        );
        await first.stop();
        expect(wrote).toEqual({
          backend: "gnome_libsecret",
          available: true,
          noKeyring: [false, false],
          told: [],
          saved: [true, true],
        });
        // The key went to the keyring: the bus carried it there, and its files changed.
        expect(keyringTraffic(first).length).toBeGreaterThan(0);
        expect(keyringFiles(profile)).not.toEqual(empty);
        const written = records(profile);
        expect(written.map((file) => file.slice(profile.userData.length + 1))).toEqual(
          expect.arrayContaining(["machine", "other-computer"]),
        );
        expect(written.length).toBeGreaterThan(2);
        // The views folder's version mark holds the version number alone; every record is sealed.
        const mark = join(profile.userData, "machine-views", "version");
        expect(readFileSync(mark, "utf8")).toBe(String(SAVED_VERSION));
        for (const file of written.filter((file) => file !== mark))
          expect(readFileSync(file).subarray(0, 3).toString()).toBe("v11");

        // A new bus and a new run of the keyring, unlocked again over the same files: all of it opens.
        const second = await newSession(profile, { password, desktop: GNOME });
        const read = await launch(profile, second, { step: "read", devices });
        await second.stop();
        expect(read).toEqual({
          backend: "gnome_libsecret",
          available: true,
          noKeyring: [false, false],
          told: [],
          read: {
            computers: entries(plan.computers),
            machines: entries([machine]),
            views: {
              [a.view.device]: sidebar(a.view),
              [b.view.device]: sidebar(b.view),
              [c.view.device]: null,
            },
          },
        });
        expect(records(profile)).toEqual(written);
        nothingPlain();
      },
    );

    it.each([
      ["a desktop Chromium doesn't know", {}, []],
      ["--password-store=basic on GNOME", GNOME, ["--password-store=basic"]],
    ] as const)(
      "#6985: basic_text is refused with the keyring unlocked on the bus (%s): nothing is sealed or written, the box says so, and nothing is sent to the keyring",
      { timeout: 120_000 },
      async (_name, desktop, args) => {
        const profile = newProfile(`basic-${(launched += 1)}`);
        const session = await newSession(profile, {
          password: randomBytes(24).toString("hex"),
          desktop,
        });
        const before = keyringFiles(profile);
        const [a] = [computer(true)];
        const plan: Plan = { computers: [a.kept], machines: [], views: [a.view] };
        const outcome = await launch(
          profile,
          session,
          { step: "refused", plan: true, devices: [a.kept.device.id] },
          { args: [...args], env: withPlan(plan) },
        );
        await session.stop();
        expect(outcome).toEqual({
          backend: "basic_text",
          available: false,
          noKeyring: [true, true],
          told: [],
          saved: [false, false],
        });
        expect(records(profile)).toEqual([]);
        expect(keyringTraffic(session)).toEqual([]);
        expect(keyringFiles(profile)).toEqual(before);
        nothingPlain();
      },
    );

    it.each([
      ["GNOME", GNOME, "gnome_libsecret"],
      ["KDE Plasma 5", { XDG_CURRENT_DESKTOP: "KDE", KDE_SESSION_VERSION: "5" }, "kwallet5"],
    ] as const)(
      "#6985: a keyring backend with no keyring to answer (%s) is refused: Chromium seals with its fixed password, and the box seals nothing and says so",
      { timeout: 120_000 },
      async (_name, desktop, backend) => {
        const profile = newProfile(`none-${(launched += 1)}`);
        const session = await newSession(profile, { password: null, desktop });
        const [a] = [computer(true)];
        const plan: Plan = { computers: [a.kept], machines: [], views: [a.view] };
        const outcome = await launch(
          profile,
          session,
          { step: "refused", plan: true, raw: true, devices: [a.kept.device.id] },
          { env: withPlan(plan) },
        );
        await session.stop();
        expect(outcome).toEqual({
          backend,
          available: false,
          // Not known until asked; then said, once.
          noKeyring: [false, true],
          told: [true],
          saved: [false, false],
          raw: { available: true, tag: "v10" },
        });
        expect(records(profile)).toEqual([]);
        nothingPlain();
      },
    );

    it(
      "#6985: an automated launch never touches a keyring: the app's own rule passes --password-store=basic before ready and makes no box, and even safeStorage asked directly sends nothing to the keyring and leaves its files as they were",
      { timeout: 120_000 },
      async () => {
        const profile = newProfile("automated");
        const session = await newSession(profile, {
          password: randomBytes(24).toString("hex"),
          desktop: GNOME,
        });
        const before = keyringFiles(profile);
        expect(Object.keys(before).length).toBeGreaterThan(0);
        const outcome = await launch(
          profile,
          session,
          { step: "automated" },
          { env: { CLAWTRATE_AUTOMATED: "1" } },
        );
        await session.stop();
        expect(outcome).toEqual({
          kind: "refused",
          passwordStore: "basic",
          box: false,
          backend: "basic_text",
          raw: { available: true, tag: "v10" },
        });
        expect(keyringTraffic(session)).toEqual([]);
        expect(keyringFiles(profile)).toEqual(before);
        expect(records(profile)).toEqual([]);
      },
    );
  },
);
