// Set up installs Claude Code (#1657), on the desktop host: the fetch, the attempt's own folder and
// script, the start record, the lock every copy of the app shares, the start and the check that
// lets only it through, and what the card says from what the app saw. The published installer is
// never fetched or run here, nor anything of Claude Code's: the host gets a fetch, a start and a
// look of the test's own, and a spawn that starts nothing. `lockf` itself is run only with an inert
// `sleep` of the test's own, in a temporary folder. No process is ever signalled.
import { parseBridgeCommand, type ClaudeCodeCheck, type ConnectionState } from "@clawtrate/core";
import { spawn as nodeSpawn, spawnSync, type ChildProcess, type spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  lookThenClean,
  answerClaudeCodeSetUp,
  ClaudeCodeSetUps,
  SET_UP_HOLD_MS,
  type ClaudeCodeSetUpHost,
  type StartRecord,
} from "../src/main/claude-code-set-up.ts";
import { ELSEWHERE } from "../src/main/claude-code-commands.ts";
import { ClaudeCodeLooks } from "../src/main/claude-code-sign-in.ts";
import type { ClaudeCodeFound } from "../src/setup/claude-code.ts";
import {
  BASH,
  claudeCodeInstallCheck,
  claudeCodeInstaller,
  fetchInstaller,
  INSTALLER_MAX_BYTES,
  installLockFile,
  LOCK_CANT_CREATE,
  installRequest,
  LOCKF,
  lockFolderUsable,
  lockUsable,
  prepareAttempt,
  sharedStartRecord,
  startRecord,
  type ClaudeCodeInstallChild,
  type ClaudeCodeInstallRequest,
  type InstallEnd,
  type InstallerGet,
  type PreparedAttempt,
} from "../src/setup/claude-code-install.ts";

const HOME = "/var/empty/someone";
const ROOT = "/var/empty/app/claude-code-install";
const LOCK = installLockFile(HOME);
const SCRIPT = `${ROOT}/attempt-AbC123/install.sh`;
const STAMP = { gatewayId: "gateway-a", target: 1 };
const page = () => true;

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

const checkOf = (status: ClaudeCodeCheck["status"]): ClaudeCodeCheck => ({
  status,
  version: status === "not-found" ? null : "2.1.120",
  plan: null,
});
const found = (status: ClaudeCodeCheck["status"]): ClaudeCodeFound => ({
  check: checkOf(status),
  signIn: null,
});

/** An install of the test's own: it runs until the test ends it, as the installer would. */
type FakeInstall = ClaudeCodeInstallChild & { end(how: InstallEnd): void };
function fakeInstall(): FakeInstall {
  const exited = deferred<InstallEnd>();
  let running = true;
  return {
    exited: exited.promise,
    running: () => running,
    end: (how) => {
      running = false;
      exited.resolve(how);
    },
  };
}

/** A record kept in memory, as the shared file would be: reserved by one attempt at a time. */
function memoryRecord(): StartRecord & { value: { at: number } | "malformed" | null } {
  let holder: object | null = null;
  const record = {
    value: null as { at: number } | "malformed" | null,
    read: () => record.value,
    reserve: (at: number) => {
      if (record.value !== null) return null;
      record.value = { at };
      const mine = { name: String(Math.random()) };
      holder = mine;
      return mine;
    },
    release: (mine: object) => {
      if (holder === mine) {
        record.value = null;
        holder = null;
      }
    },
    names: (): readonly string[] => (record.value === null ? [] : ["the-record"]),
    remove: (before: readonly string[]) => {
      if (!before.includes("the-record")) return;
      record.value = null;
      holder = null;
    },
  };
  return record;
}

/** A host of the test's own: its looks answer as told; its start records and starts a fake. */
function setUpHost(options: { answers?: ClaudeCodeFound[]; lock?: boolean } = {}) {
  const state = {
    connection: {
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:18789",
      gatewayId: "gateway-a",
      target: 1,
    } as ConnectionState,
  };
  const at = { proved: true, lock: options.lock ?? true, time: 1_000_000, fetches: 0, looks: 0 };
  const events: string[] = [];
  const started: PreparedAttempt[] = [];
  const installs: FakeInstall[] = [];
  const removed: string[] = [];
  const record = memoryRecord();
  const answers = [...(options.answers ?? [found("not-found")])];
  let attempts = 0;
  const host: ClaudeCodeSetUpHost = {
    find: async () => {
      at.looks++;
      events.push("look");
      return answers.length > 1 ? answers.shift()! : answers[0]!;
    },
    looks: new ClaudeCodeLooks(),
    client: {
      state,
      gatewayOnThisMac: () => at.proved && state.connection.status === "connected",
    },
    lockUsable: () => at.lock,
    fetch: async () => {
      at.fetches++;
      events.push("fetch");
      return new TextEncoder().encode("#!/bin/bash\necho a stand-in\n");
    },
    installer: {
      prepare: async () => ({ script: `${ROOT}/attempt-Fake0${++attempts}/install.sh` }),
      start: (attempt) => {
        events.push(`start with the record ${record.value === null ? "absent" : "written"}`);
        started.push(attempt);
        const install = fakeInstall();
        installs.push(install);
        return install;
      },
      remove: (attempt) => void removed.push(attempt.script),
    },
    record: {
      read: () => record.read(),
      reserve: (time) => {
        events.push("record");
        return record.reserve(time);
      },
      release: (mine) => record.release(mine),
      names: () => record.names(),
      remove: (before) => record.remove(before),
    },
    now: () => at.time,
  };
  return { host, state, at, events, started, installs, removed, record };
}

const normal = (code: number): InstallEnd => ({ code, signal: null, started: true });
const settle = () => new Promise((done) => setTimeout(done, 5));

describe("the start of an install", () => {
  /** A spawn of the test's own: it starts nothing, and records what it was asked. */
  function spy() {
    const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
    const children: Array<EventEmitter & { kills: number }> = [];
    const fake = ((command: string, args: string[], options: Record<string, unknown>) => {
      calls.push({ command, args, options });
      const child = Object.assign(new EventEmitter(), {
        pid: 4_100_000,
        kills: 0,
        kill() {
          child.kills++;
          return true;
        },
      });
      children.push(child);
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;
    return { fake, calls, children };
  }

  it("F-644 term 2, 8: it is exactly lockf -k -s -t 0 with the shared lock, then bash and this attempt's script, every stream ignored, in the app's own group, no shell", async () => {
    const { fake, calls } = spy();
    const root = tempDir("set-up-root-");
    const installer = claudeCodeInstaller({
      lockFile: LOCK,
      root,
      home: HOME,
      lang: "en_US.UTF-8",
      spawn: fake,
    });
    const attempt = await installer.prepare(new TextEncoder().encode("#!/bin/bash\n"));
    installer.start(attempt);
    expect(calls).toEqual([
      {
        command: "/usr/bin/lockf",
        args: ["-k", "-s", "-t", "0", LOCK, "/bin/bash", attempt.script],
        options: {
          cwd: join(attempt.script, ".."),
          env: { HOME, LANG: "en_US.UTF-8", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
          stdio: ["ignore", "ignore", "ignore"],
          detached: false,
          shell: false,
        },
      },
    ]);
  });

  it("F-644 term 2: the lock is one fixed file under the person's home, the same for every copy of the app, whatever its own folder", () => {
    // The platform's own separator: a Mac's path, and on Windows (where Set up never starts) the
    // same parts.
    expect(installLockFile("/h/someone")).toBe(
      process.platform === "win32"
        ? "\\h\\someone\\Library\\Application Support\\Clawtrate\\claude-code-install.lock"
        : "/h/someone/Library/Application Support/Clawtrate/claude-code-install.lock",
    );
    // Not in an app's own data folder: the same for a build or channel with another one.
    expect(installRequest(LOCK, SCRIPT, HOME, "C").args[4]).toBe(LOCK);
  });

  it("F-644 term 9: each near miss is refused before anything starts", () => {
    const start = claudeCodeInstallCheck(LOCK, ROOT);
    const good = installRequest(LOCK, SCRIPT, HOME, "en_US.UTF-8");
    const misses: Array<[string, ClaudeCodeInstallRequest]> = [
      [
        "another lock path",
        { ...good, args: good.args.map((a) => (a === LOCK ? "/tmp/x.lock" : a)) },
      ],
      ["no -t 0", { ...good, args: ["-k", "-s", LOCK, BASH, SCRIPT] }],
      ["a timeout that waits", { ...good, args: ["-k", "-s", "-t", "5", LOCK, BASH, SCRIPT] }],
      ["no -k", { ...good, args: ["-s", "-t", "0", "-n", LOCK, BASH, SCRIPT] }],
      [
        "a script outside an attempt's folder",
        { ...installRequest(LOCK, "/tmp/attempt-AbC123/install.sh", HOME, "C") },
      ],
      [
        "a script in the root itself",
        { ...installRequest(LOCK, `${ROOT}/install.sh`, HOME, "C"), cwd: ROOT },
      ],
      [
        "another script name",
        { ...installRequest(LOCK, `${ROOT}/attempt-AbC123/other.sh`, HOME, "C") },
      ],
      ["bash with -c", { ...good, args: ["-k", "-s", "-t", "0", LOCK, BASH, "-c", "echo"] }],
      ["bash with a second argument", { ...good, args: [...good.args, "--extra"] }],
      [
        "another program under lockf",
        { ...good, args: good.args.map((a) => (a === BASH ? "/bin/sh" : a)) },
      ],
      ["not lockf", { ...good, program: "/usr/local/bin/lockf" }],
      ["a variable it doesn't pass", { ...good, env: { ...good.env, BROWSER: "/bin/sh" } }],
      ["another folder", { ...good, cwd: ROOT }],
    ];
    for (const [name, request] of misses)
      expect({
        name,
        threw: (() => {
          try {
            start(request);
            return false;
          } catch {
            return true;
          }
        })(),
      }).toEqual({ name, threw: true });
    expect(() => claudeCodeInstallCheck(LOCK, ROOT)(good)).not.toThrow();
  });

  it("F-644 term 8, 9: the installer starts only an attempt it prepared itself, once, with a command and environment of its own", async () => {
    const { fake, calls } = spy();
    const root = tempDir("set-up-root-");
    const make = () =>
      claudeCodeInstaller({ lockFile: LOCK, root, home: HOME, lang: "C", spawn: fake });
    const installer = make();
    const mine = await installer.prepare(new TextEncoder().encode("#!/bin/bash\n"));
    const theirs = await make().prepare(new TextEncoder().encode("#!/bin/bash\n"));
    for (const substituted of [
      theirs,
      { script: mine.script },
      { ...mine, script: theirs.script },
    ] as PreparedAttempt[])
      expect(() => installer.start(substituted)).toThrow(/didn't prepare/);
    // A changed PATH in the app's own environment changes nothing of the install's.
    const path = process.env.PATH;
    process.env.PATH = `/tmp/elsewhere:${path}`;
    try {
      installer.start(mine);
    } finally {
      process.env.PATH = path;
    }
    // Once: the same attempt never starts twice.
    expect(() => installer.start(mine)).toThrow(/didn't prepare/);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args.at(-1)).toBe(mine.script);
    expect(calls[0]!.options.env).toEqual({
      HOME,
      LANG: "C",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    });
  });

  it("F-644 term 1: nothing ends an install: it has no way to, and the code that starts it signals nothing", async () => {
    const { fake, children } = spy();
    const installer = claudeCodeInstaller({
      lockFile: LOCK,
      root: tempDir("set-up-root-"),
      home: HOME,
      lang: "C",
      spawn: fake,
    });
    const install = installer.start(
      await installer.prepare(new TextEncoder().encode("#!/bin/bash\n")),
    );
    expect(Object.keys(install).sort()).toEqual(["exited", "running"]);
    // An error once it runs (a signal that couldn't be sent) is not its end.
    children[0]!.emit("error", new Error("EPERM"));
    expect(install.running()).toBe(true);
    children[0]!.emit("exit", 0, null);
    expect(install.running()).toBe(false);
    expect(children[0]!.kills).toBe(0);
    for (const path of [
      "../src/main/claude-code-set-up.ts",
      "../src/setup/claude-code-install.ts",
    ]) {
      const source = readFileSync(new URL(path, import.meta.url), "utf8");
      expect(source).not.toMatch(/\.kill\(|process\.kill|detached:\s*true|pkill|killall/);
    }
    // Quit waits for nothing of it, and stops nothing of it.
    const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const quit = main.slice(main.indexOf('app.on("before-quit"'));
    expect(quit.slice(0, quit.indexOf("\n});"))).not.toMatch(/claudeSetUps|Install/);
  });

  it("F-644 term 2: with the real lockf and an inert command of the test's own holding it, a second start that can't take the lock runs nothing and exits 75", async () => {
    const folder = tempDir("set-up-lock-");
    const lock = join(folder, "the.lock");
    // Where the system has no `lockf` (CI's Linux), there is no lock, and so no install.
    if (!existsSync(LOCKF)) {
      expect(lockUsable(join(folder, "kept", "claude-code-install.lock"))).toBe(false);
      return;
    }
    const marker = join(folder, "ran");
    const held = join(folder, "held");
    const letGo = join(folder, "let-go");
    // The first holds the lock until the test lets it go: it marks when it holds it, then waits.
    const first = nodeSpawn(
      LOCKF,
      [
        "-k",
        "-s",
        "-t",
        "0",
        lock,
        "/bin/sh",
        "-c",
        // The paths as arguments, never in the command's text.
        'touch "$1"; while [ ! -e "$2" ]; do sleep 0.05; done',
        "holder",
        held,
        letGo,
      ],
      { stdio: "ignore" },
    );
    const firstEnded = new Promise((done) => first.once("exit", done));
    await vi.waitFor(() => expect(existsSync(held)).toBe(true), { timeout: 30_000 });
    const second = nodeSpawn(LOCKF, ["-k", "-s", "-t", "0", lock, "/usr/bin/touch", marker], {
      stdio: "ignore",
    });
    const code = await new Promise<number | null>((done) => second.once("exit", done));
    expect(code).toBe(75);
    expect(existsSync(marker)).toBe(false);
    // Only now, the second refused, the first lets go.
    writeFileSync(letGo, "");
    await firstEnded;
    // Kept between runs, the same file.
    const inode = statSync(lock).ino;
    const third = nodeSpawn(LOCKF, ["-k", "-s", "-t", "0", lock, "/usr/bin/touch", marker], {
      stdio: "ignore",
    });
    expect(await new Promise((done) => third.once("exit", done))).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(statSync(lock).ino).toBe(inode);
  });

  it.skipIf(!existsSync(LOCKF))(
    "F-644: with the real lockf, a lock file it can't create runs nothing and exits 73",
    async () => {
      const folder = tempDir("set-up-lock-");
      const marker = join(folder, "ran");
      const run = nodeSpawn(
        LOCKF,
        ["-k", "-s", "-t", "0", join(folder, "gone", "the.lock"), "/usr/bin/touch", marker],
        { stdio: "ignore" },
      );
      expect(await new Promise((done) => run.once("exit", done))).toBe(LOCK_CANT_CREATE);
      expect(existsSync(marker)).toBe(false);
    },
  );
});

describe("the fetch", () => {
  /** A network of the test's own: each address answers as the test says. */
  function network(
    answers: Record<string, { status: number; location?: string; body?: Uint8Array[] }>,
  ) {
    const asked: string[] = [];
    const get: InstallerGet = async (url) => {
      asked.push(url.href);
      const answer = answers[url.href] ?? { status: 404 };
      return {
        status: answer.status,
        location: answer.location ?? null,
        body: (async function* () {
          for (const part of answer.body ?? []) yield part;
        })(),
        close: () => {},
      };
    };
    return { get, asked };
  }
  const bytes = (text: string) => new TextEncoder().encode(text);

  it("F-644 term 7: exactly Anthropic's address, its redirects followed by hand to its two hosts only", async () => {
    const { get, asked } = network({
      "https://claude.ai/install.sh": {
        status: 302,
        location: "https://downloads.claude.ai/x/install.sh",
      },
      "https://downloads.claude.ai/x/install.sh": { status: 200, body: [bytes("#!/bin/bash\n")] },
    });
    expect(new TextDecoder().decode(await fetchInstaller(get))).toBe("#!/bin/bash\n");
    expect(asked).toEqual([
      "https://claude.ai/install.sh",
      "https://downloads.claude.ai/x/install.sh",
    ]);
    for (const location of [
      "https://example.com/install.sh",
      "http://downloads.claude.ai/install.sh",
      "https://downloads.claude.ai:8443/install.sh",
      `https://${["someone", "secret"].join(":")}@downloads.claude.ai/install.sh`,
      "https://claude.ai.example.com/install.sh",
    ]) {
      const { get: led, asked: tried } = network({
        "https://claude.ai/install.sh": { status: 301, location },
      });
      await expect(fetchInstaller(led)).rejects.toThrow(/refusing to fetch the installer/);
      expect(tried).toEqual(["https://claude.ai/install.sh"]);
    }
  });

  it("F-644 term 7: only a complete 200 within the cap; anything else, nothing", async () => {
    await expect(
      fetchInstaller(network({ "https://claude.ai/install.sh": { status: 500 } }).get),
    ).rejects.toThrow(/answered 500/);
    const big = new Uint8Array(INSTALLER_MAX_BYTES + 1);
    await expect(
      fetchInstaller(network({ "https://claude.ai/install.sh": { status: 200, body: [big] } }).get),
    ).rejects.toThrow(/larger than expected/);
    const loop = network({
      "https://claude.ai/install.sh": { status: 302, location: "https://claude.ai/install.sh" },
    });
    await expect(fetchInstaller(loop.get)).rejects.toThrow(/led nowhere/);
  });

  it("F-644 term 7: one deadline across every redirect and byte", async () => {
    vi.useFakeTimers();
    try {
      // Each answer and each body takes 40 of the 100, and each gives up when the fetch's signal
      // aborts, as Node's own do: the second hop's body can't finish.
      const wait = (ms: number, signal: AbortSignal) =>
        new Promise<void>((done, fail) => {
          const timer = setTimeout(done, ms);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            fail(signal.reason);
          });
        });
      let hops = 0;
      const get: InstallerGet = async (url, signal) => {
        await wait(40, signal);
        hops++;
        return {
          status: hops === 1 ? 302 : 200,
          location: hops === 1 ? "https://downloads.claude.ai/install.sh" : null,
          body: (async function* () {
            await wait(40, signal);
            yield new Uint8Array(1);
          })(),
          close: () => {},
        };
      };
      const began = Date.now();
      const fetching = fetchInstaller(get, 100).catch((error: Error) => ({
        message: error.message,
        after: Date.now() - began,
      }));
      await vi.advanceTimersByTimeAsync(200);
      // At the deadline itself, not when the body would have answered.
      expect(await fetching).toEqual({
        message: expect.stringMatching(/took too long/),
        after: 100,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("F-644 term 7: written to a file this attempt creates, in a new 0700 folder of the app's own", async () => {
    const root = join(tempDir("set-up-root-"), "claude-code-install");
    const script = await prepareAttempt(root, bytes("#!/bin/bash\n"));
    expect(dirname(dirname(script))).toBe(root);
    expect(basename(dirname(script))).toMatch(/^attempt-[A-Za-z0-9]{6}$/);
    expect(basename(script)).toBe("install.sh");
    if (process.platform === "win32")
      // Windows keeps no such modes, and has no lock either: no install is ever started there.
      expect(lockUsable(join(root, "claude-code-install.lock"))).toBe(false);
    else {
      expect(statSync(join(script, "..")).mode & 0o777).toBe(0o700);
      expect(statSync(script).mode & 0o777).toBe(0o600);
    }
    expect(readFileSync(script, "utf8")).toBe("#!/bin/bash\n");
    // Another attempt gets a folder of its own.
    expect(join(await prepareAttempt(root, bytes("x")), "..")).not.toBe(join(script, ".."));
  });

  it("F-644 term 5: the start record holds the start time and nothing else; anything else is malformed", () => {
    const folder = tempDir("set-up-record-");
    const record = startRecord(folder);
    expect(record.read()).toBeNull();
    const mine = record.reserve(1_700_000_000_000)!;
    const file = join(folder, "claude-code-install-starts", mine.name);
    expect(readFileSync(file, "utf8")).toBe("2023-11-14T22:13:20.000Z");
    expect(record.read()).toEqual({ at: 1_700_000_000_000 });
    writeFileSync(file, "yesterday-ish");
    expect(record.read()).toBe("malformed");
    record.remove(record.names());
    expect(record.read()).toBeNull();
  });
});

describe("Set up on the desktop host", () => {
  it("F-644 term 8: right before the start, with no wait after: a fresh look that finds nothing, then the record, then the start", async () => {
    const made = setUpHost();
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: true });
    expect(made.events).toEqual(["fetch", "look", "record", "start with the record written"]);
    expect(made.started[0]!.script).toBe(`${ROOT}/attempt-Fake01/install.sh`);
    expect(await setUps.state(made.host, page)).toEqual({ phase: "installing" });
  });

  it("F-644 term 8: a look that finds Claude Code, the page, the proof or the gateway gone before the start, starts nothing and leaves nothing", async () => {
    for (const change of ["signed-out", "other", "unknown", "page", "proof", "gateway"] as const) {
      const made = setUpHost({
        answers: [
          found(
            ["signed-out", "other", "unknown"].includes(change) ? (change as "other") : "not-found",
          ),
        ],
      });
      const gone = { page: false };
      const find = made.host.find!;
      made.host.find = async () => {
        if (change === "page") gone.page = true;
        if (change === "proof") made.at.proved = false;
        if (change === "gateway")
          made.state.connection = { ...made.state.connection, gatewayId: "gateway-b" };
        return find();
      };
      const setUps = new ClaudeCodeSetUps();
      expect({ change, answer: await setUps.setUp(STAMP, made.host, () => !gone.page) }).toEqual({
        change,
        answer: { started: false },
      });
      expect(made.started).toEqual([]);
      expect(made.record.value).toBeNull();
      expect(made.removed).toEqual([`${ROOT}/attempt-Fake01/install.sh`]);
    }
  });

  it("F-644 term 8: one install for the whole app, reserved before any wait: presses from two windows start one", async () => {
    const made = setUpHost();
    const setUps = new ClaudeCodeSetUps();
    const answers = await Promise.all([
      setUps.setUp(STAMP, made.host, () => true),
      setUps.setUp(STAMP, made.host, () => true),
      setUps.setUp(STAMP, made.host, () => true),
    ]);
    expect(answers).toEqual([{ started: true }, { started: false }, { started: false }]);
    expect(made.at.fetches).toBe(1);
    expect(made.started).toHaveLength(1);
    // While it runs, a press starts nothing either.
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
    expect(made.started).toHaveLength(1);
  });

  it("F-644 term 8: only the stamp crosses; elsewhere it is refused", async () => {
    expect(
      parseBridgeCommand({
        type: "setUpClaudeCode",
        stamp: STAMP,
        url: "https://example.com",
        script: "/tmp/x",
      }),
    ).toEqual({ type: "setUpClaudeCode", stamp: STAMP });
    for (const change of ["no look", "page", "proof", "unnamed"] as const) {
      const made = setUpHost();
      if (change === "no look") made.host.find = null;
      if (change === "proof") made.at.proved = false;
      const stamp = change === "unnamed" ? { ...STAMP, gatewayId: null } : STAMP;
      await expect(
        new ClaudeCodeSetUps().setUp(stamp, made.host, () => change !== "page"),
      ).rejects.toThrow(ELSEWHERE);
      expect(made.at.fetches).toBe(0);
    }
  });

  it("F-644 term 7: a fetch that fails starts nothing and is said; Try again is offered while the lock is usable", async () => {
    const made = setUpHost();
    made.host.fetch = async () => {
      throw new Error("offline");
    };
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
    expect(made.started).toEqual([]);
    expect(await setUps.state(made.host, page)).toEqual({
      phase: "unfinished",
      retry: true,
      cause: { kind: "network" },
    });
    // The lock no longer usable since: the cause stays, and Try again, which could start nothing,
    // isn't offered.
    made.at.lock = false;
    expect(await setUps.state(made.host, page)).toEqual({
      phase: "unfinished",
      retry: false,
      cause: { kind: "network" },
    });
  });

  it("F-644: no room on this Mac for the attempt starts nothing and is said; Try again is offered", async () => {
    const made = setUpHost();
    made.host.installer.prepare = async () => {
      throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    };
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
    expect(made.started).toEqual([]);
    expect(await setUps.state(made.host, page)).toEqual({
      phase: "unfinished",
      retry: true,
      cause: { kind: "room" },
    });
  });

  it("F-644 term 1: the install outlives its page and its gateway: nothing ends it, and the card says installing wherever it opens", async () => {
    const made = setUpHost();
    const setUps = new ClaudeCodeSetUps();
    await setUps.setUp(STAMP, made.host, page);
    made.state.connection = { ...made.state.connection, gatewayId: "gateway-b" };
    made.at.proved = false;
    made.at.time += SET_UP_HOLD_MS * 3;
    expect(made.installs[0]!.running()).toBe(true);
    made.at.proved = true;
    expect(await setUps.state(made.host, page)).toEqual({ phase: "installing" });
  });

  it("F-644 term 4: Try again only after a normal end this run saw, a fresh look that finds nothing, and the lock taken", async () => {
    const made = setUpHost();
    const setUps = new ClaudeCodeSetUps();
    await setUps.setUp(STAMP, made.host, page);
    made.installs[0]!.end(normal(1));
    await settle();
    // Seen to end normally: its script and record go, and Try again is offered, with its cause.
    expect(made.removed).toEqual([`${ROOT}/attempt-Fake01/install.sh`]);
    expect(made.record.value).toBeNull();
    // An end with an error: no cause line, which would say the title again.
    expect(await setUps.state(made.host, page)).toEqual({
      phase: "unfinished",
      retry: true,
      cause: null,
    });
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: true });
    expect(made.started).toHaveLength(2);
  });

  it("F-644: lockf that couldn't create the lock file ran nothing: the card says the installer wasn't allowed to start", async () => {
    const made = setUpHost();
    const setUps = new ClaudeCodeSetUps();
    await setUps.setUp(STAMP, made.host, page);
    made.installs[0]!.end(normal(73));
    await settle();
    expect(made.removed).toEqual([`${ROOT}/attempt-Fake01/install.sh`]);
    expect(made.record.value).toBeNull();
    expect(await setUps.state(made.host, page)).toEqual({
      phase: "unfinished",
      retry: true,
      cause: { kind: "refused" },
    });
  });

  it("F-644 term 6: the lock is asked again right before the start: one that stopped being usable since the press starts nothing", async () => {
    const made = setUpHost();
    const find = made.host.find!;
    made.host.find = () => {
      // The lock's folder made writable by others after the download, as late as the look: only a
      // check after the look, right before the start, sees it.
      made.at.lock = false;
      return find();
    };
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
    expect(made.started).toEqual([]);
    expect(made.events).not.toContain("record");
    expect(made.record.value).toBeNull();
    expect(made.removed).toEqual([`${ROOT}/attempt-Fake01/install.sh`]);
    expect(await setUps.state(made.host, page)).toEqual({ phase: "none", available: false });
  });

  it("F-644 term 5: an end that wasn't normal fails closed: its record and script stay, no start is offered, and Try again never is", async () => {
    // A signal, no code, and the exits the installer and `lockf` can both give (70, 75, and 71,
    // which `lockf` gives when `waitpid` fails while the installer may still run): the app can't
    // tell, so it never says another copy is installing, nor offers Try again.
    for (const end of [
      { code: null, signal: "SIGKILL", started: true },
      { code: 70, signal: null, started: true },
      { code: 71, signal: null, started: true },
      { code: 75, signal: null, started: true },
    ]) {
      const made = setUpHost();
      const setUps = new ClaudeCodeSetUps();
      await setUps.setUp(STAMP, made.host, page);
      made.installs[0]!.end(end);
      await settle();
      expect(made.removed).toEqual([]);
      expect(made.record.value).not.toBeNull();
      // Installing while its record is young, as the app can't tell; then didn't finish.
      expect(await setUps.state(made.host, page)).toEqual({ phase: "installing" });
      made.at.time += SET_UP_HOLD_MS;
      expect(await setUps.state(made.host, page)).toEqual({
        phase: "unfinished",
        retry: false,
        cause: null,
      });
      expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
      expect(made.started).toHaveLength(1);
      expect(made.at.fetches).toBe(1);
    }
  });

  it("F-644 term 5, 3: a start on record no run saw end: installing for ten minutes, then didn't finish with no Try again; ten minutes permit nothing", async () => {
    const made = setUpHost();
    made.record.value = { at: made.at.time - 60_000 };
    // A new run of the app: it saw nothing end.
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.state(made.host, page)).toEqual({ phase: "installing" });
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
    made.at.time += SET_UP_HOLD_MS;
    expect(await setUps.state(made.host, page)).toEqual({
      phase: "unfinished",
      retry: false,
      cause: null,
    });
    // Expired, malformed or from the future: still no start, and no earlier script touched.
    for (const value of [{ at: 0 }, "malformed" as const, { at: made.at.time + 3_600_000 }]) {
      made.record.value = value;
      expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
      expect((await setUps.state(made.host, page)).phase).toBe("unfinished");
    }
    expect(made.started).toEqual([]);
    expect(made.at.fetches).toBe(0);
    expect(made.removed).toEqual([]);
  });

  it("F-644 term 5, 3: the check finding Claude Code takes the record away and lets go of nothing else", async () => {
    const made = setUpHost();
    const setUps = new ClaudeCodeSetUps();
    await setUps.setUp(STAMP, made.host, page);
    setUps.found(made.host.record, made.host.record.names());
    expect(made.record.value).toBeNull();
    // Still running: the card says so until its end is seen, and no second one starts.
    expect(await setUps.state(made.host, page)).toEqual({ phase: "installing" });
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
    expect(made.started).toHaveLength(1);
  });

  it("F-644 term 6: no lock, no install: the card keeps its words, and nothing is fetched or started", async () => {
    const made = setUpHost({ lock: false });
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.state(made.host, page)).toEqual({ phase: "none", available: false });
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
    expect(made.at.fetches).toBe(0);
    expect(made.started).toEqual([]);
    expect(await setUps.state(setUpHost().host, page)).toEqual({ phase: "none", available: true });
  });

  it("F-644: a start the check refuses starts nothing and leaves no record", async () => {
    const made = setUpHost();
    made.host.installer.start = () => {
      throw new Error("refusing a command Set up doesn't start");
    };
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
    expect(made.record.value).toBeNull();
    expect(made.removed).toHaveLength(1);
    expect(await setUps.state(made.host, page)).toEqual({ phase: "none", available: true });
  });

  it("F-644: the state is answered only for the app's page and a gateway proved on this Mac", async () => {
    const made = setUpHost();
    const setUps = new ClaudeCodeSetUps();
    expect(
      await answerClaudeCodeSetUp({ type: "claudeCodeSetUp" }, setUps, made.host, () => false),
    ).toEqual({ phase: "none", available: false });
    made.at.proved = false;
    expect(
      await answerClaudeCodeSetUp({ type: "claudeCodeSetUp" }, setUps, made.host, page),
    ).toEqual({ phase: "none", available: false });
  });
});

describe("the shared record, the lock's folder and the installer's file", () => {
  it("F-644 term 5: one record for every copy: reserved by one attempt only, unreadable counts as there, and only its owner removes it", () => {
    const folder = tempDir("set-up-shared-");
    const lock = join(folder, "claude-code-install.lock");
    // Two copies of the app, each its own data folder: the record is beside the lock, one file.
    const a = sharedStartRecord(lock);
    const b = sharedStartRecord(lock);
    const mine = a.reserve(1_000)!;
    expect(mine).not.toBeNull();
    expect(b.reserve(2_000)).toBeNull();
    expect(b.read()).toEqual({ at: 1_000 });
    // An older attempt never clears a newer reservation.
    a.remove(a.names());
    const newer = b.reserve(3_000)!;
    a.release(mine);
    expect(b.read()).toEqual({ at: 3_000 });
    b.release(newer);
    expect(b.read()).toBeNull();
    // Only "no such folder" is absent: records that can't be read are a record.
    rmSync(join(folder, "claude-code-install-starts"), { recursive: true });
    writeFileSync(join(folder, "claude-code-install-starts"), "not a folder");
    expect(a.read()).toBe("malformed");
    expect(() => a.reserve(4_000)).toThrow();
  });

  it("F-644 term 5: a copy with another data folder and the same home starts nothing while the first's record stands", async () => {
    const shared = memoryRecord();
    const first = setUpHost();
    first.host.record = shared;
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.setUp(STAMP, first.host, page)).toEqual({ started: true });
    // Its supervisor lost: the writer may still run, and the record stays.
    first.installs[0]!.end({ code: null, signal: "SIGKILL", started: true });
    await settle();
    const other = setUpHost();
    other.host.record = shared;
    const otherSetUps = new ClaudeCodeSetUps();
    expect(await otherSetUps.setUp(STAMP, other.host, page)).toEqual({ started: false });
    expect(other.started).toEqual([]);
    expect(other.at.fetches).toBe(0);
    expect(await otherSetUps.state(other.host, page)).toEqual({ phase: "installing" });
  });

  it("F-644 term 8: the page gone while the attempt was prepared: no look (no probe of Claude Code) and no start", async () => {
    const made = setUpHost();
    const held = deferred();
    let shown = true;
    const prepare = made.host.installer.prepare;
    made.host.installer.prepare = async (bytes) => {
      await held.promise;
      return prepare(bytes);
    };
    const pressed = new ClaudeCodeSetUps().setUp(STAMP, made.host, () => shown);
    await settle();
    shown = false;
    held.resolve();
    expect(await pressed).toEqual({ started: false });
    expect(made.at.looks).toBe(0);
    expect(made.started).toEqual([]);
    expect(made.removed).toHaveLength(1);
  });

  it("F-644 term 7: every byte written before a script is handed on; a short write is finished, one that takes nothing fails and leaves no folder", async () => {
    const root = tempDir("set-up-write-");
    const script = new TextEncoder().encode("#!/bin/bash\n:\n");
    // A writer that takes 3 bytes at a time: the whole file is still written.
    const short = (fd: number, bytes: Uint8Array, offset: number, length: number) =>
      writeSync(fd, bytes, offset, Math.min(3, length));
    const path = await prepareAttempt(root, script, short);
    expect(readFileSync(path)).toEqual(Buffer.from(script));
    // One that takes nothing: nothing is handed on, and its folder goes.
    let calls = 0;
    const none = (fd: number, bytes: Uint8Array, offset: number, length: number) =>
      ++calls === 1 ? writeSync(fd, bytes, offset, 3) : (void length, 0);
    await expect(prepareAttempt(root, script, none)).rejects.toThrow(/written whole/);
    expect(readdirSync(root)).toEqual([path.split("/").at(-2)]);
    // Through the host: an attempt that couldn't be written whole never reaches the start.
    const made = setUpHost();
    made.host.installer.prepare = () =>
      prepareAttempt(root, script, none).then((s) => ({ script: s }));
    expect(await new ClaudeCodeSetUps().setUp(STAMP, made.host, page)).toEqual({ started: false });
    expect(made.started).toEqual([]);
  });

  it("F-644 term 6: the lock's folder and file must be this person's, not links, and writable by no one else", async () => {
    const root = tempDir("set-up-lockdir-");
    // Absent: made 0700 and 0600, and usable.
    const fresh = join(root, "fresh", "claude-code-install.lock");
    if (process.platform === "win32") {
      // No owner to prove on Windows: the folder rule can't hold, so there is no lock, no install.
      expect(lockFolderUsable(fresh)).toBe(false);
      expect(lockUsable(fresh)).toBe(false);
      return;
    }
    expect(lockFolderUsable(fresh)).toBe(true);
    // Usable for an install only where the lock tool is there too (not on CI's Linux).
    expect(lockUsable(fresh)).toBe(existsSync(LOCKF) && existsSync(BASH));
    expect(statSync(join(root, "fresh")).mode & 0o777).toBe(0o700);
    expect(statSync(fresh).mode & 0o777).toBe(0o600);
    // A folder others may write to.
    const open = join(root, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    expect(lockFolderUsable(join(open, "claude-code-install.lock"))).toBe(false);
    // A folder that is a link.
    symlinkSync(join(root, "fresh"), join(root, "linked"));
    expect(lockFolderUsable(join(root, "linked", "claude-code-install.lock"))).toBe(false);
    // A lock file that is a link, or writable by others.
    const folder = join(root, "kept");
    mkdirSync(folder, { mode: 0o700 });
    symlinkSync(fresh, join(folder, "claude-code-install.lock"));
    expect(lockFolderUsable(join(folder, "claude-code-install.lock"))).toBe(false);
    const other = join(root, "other");
    mkdirSync(other, { mode: 0o700 });
    writeFileSync(join(other, "claude-code-install.lock"), "");
    chmodSync(join(other, "claude-code-install.lock"), 0o666);
    expect(lockFolderUsable(join(other, "claude-code-install.lock"))).toBe(false);
  });

  it("F-644 term 6: lockf that can't be started (ENOENT, EACCES) shows today's words, never Try again", async () => {
    for (const error of ["ENOENT", "EACCES"]) {
      const made = setUpHost();
      const setUps = new ClaudeCodeSetUps();
      await setUps.setUp(STAMP, made.host, page);
      made.installs[0]!.end({ code: null, signal: null, started: false, error });
      await settle();
      expect(await setUps.state(made.host, page)).toEqual({ phase: "none", available: false });
      expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
      expect(made.started).toHaveLength(1);
      expect(made.record.value).toBeNull();
    }
  });

  it("F-644: a cleanup of the record that fails never changes what the look found", async () => {
    const setUps = new ClaudeCodeSetUps();
    const record = memoryRecord();
    record.remove = () => {
      throw Object.assign(new Error("is a directory"), { code: "EISDIR" });
    };
    const seen = found("signed-out");
    expect(await lookThenClean(setUps, record, async () => seen)()).toBe(seen);
    // A real record whose folder can't be read: the same.
    const folder = tempDir("set-up-clean-");
    writeFileSync(join(folder, "claude-code-install-starts"), "not a folder");
    expect(await lookThenClean(setUps, startRecord(folder), async () => seen)()).toBe(seen);
  });

  it("F-644 term 5: a reservation that couldn't be written whole leaves no record: once there is room, a press starts", async () => {
    const folder = tempDir("set-up-full-");
    let full = true;
    const record = startRecord(folder, {
      write: (fd, bytes, offset, length) => {
        if (full) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
        return writeSync(fd, bytes, offset, length);
      },
    });
    expect(() => record.reserve(1_000)).toThrow(/no space/);
    // Published whole or not at all: nothing of it is a record, and nothing of it is left.
    expect(record.read()).toBeNull();
    expect(readdirSync(join(folder, "claude-code-install-starts"))).toEqual([]);
    // Through the host: the press starts nothing, and once there is room the next one starts.
    const made = setUpHost();
    made.host.record = record;
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: false });
    expect(made.started).toEqual([]);
    full = false;
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: true });
  });

  it("F-644 term 5: a record taken away between its publishing and the check after it grants nothing: no installer starts without its record", async () => {
    for (const away of ["the record", "the folder"] as const) {
      const folder = tempDir("set-up-gone-");
      const records = join(folder, "claude-code-install-starts");
      let armed = true;
      const record = startRecord(folder, {
        // The first listing that finds a published record is the one after the rename: right
        // before it answers, the record goes, as another copy's check finding Claude Code would
        // take it, or its whole folder.
        list: (path) => {
          const there = readdirSync(path);
          const published = there.find((name) => name.endsWith(".start"));
          if (armed && published) {
            armed = false;
            rmSync(away === "the folder" ? records : join(records, published), {
              recursive: true,
              force: true,
            });
          }
          return readdirSync(path);
        },
      });
      expect({ away, reserved: record.reserve(1_000) }).toEqual({ away, reserved: null });
      expect(record.read()).toBeNull();
      // Through the host: the press starts nothing.
      armed = true;
      const made = setUpHost();
      made.host.record = record;
      expect(await new ClaudeCodeSetUps().setUp(STAMP, made.host, page)).toEqual({
        started: false,
      });
      expect(made.started).toEqual([]);
    }
  });

  it("F-644 term 5: a listing that fails right after publishing leaves no record behind: the next press may start", async () => {
    const folder = tempDir("set-up-unread-");
    let failing = true;
    const record = startRecord(folder, {
      // The first listing that finds a published record, the one after the rename, fails once.
      list: (path) => {
        const there = readdirSync(path);
        if (failing && there.some((name) => name.endsWith(".start"))) {
          failing = false;
          throw Object.assign(new Error("input/output error"), { code: "EIO" });
        }
        return there;
      },
    });
    expect(() => record.reserve(1_000)).toThrow(/input\/output error/);
    // Its own published name went with the failure: nothing fails closed for an installer that
    // never started.
    expect(readdirSync(join(folder, "claude-code-install-starts"))).toEqual([]);
    expect(record.read()).toBeNull();
    const made = setUpHost();
    made.host.record = record;
    expect(await new ClaudeCodeSetUps().setUp(STAMP, made.host, page)).toEqual({ started: true });
  });

  it("F-644 term 5: something under a record's name that isn't a regular file is malformed, and reading it never waits, a pipe with no writer included", () => {
    const folder = tempDir("set-up-strange-");
    const records = join(folder, "claude-code-install-starts");
    mkdirSync(records, { mode: 0o700 });
    // Under a record's own name: 32 hex digits.
    const at = (digit: string) => join(records, `${digit.repeat(32)}.start`);
    /** The record read in a child of the test's own, with a deadline: a read that waited fails. */
    const readApart = () => {
      const child = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          "const { startRecord } = await import(process.argv[1]); console.log(JSON.stringify(startRecord(process.argv[2]).read()));",
          new URL("../src/setup/claude-code-install.ts", import.meta.url).pathname,
          folder,
        ],
        { encoding: "utf8", timeout: 15_000 },
      );
      expect(child.error?.message ?? null, "the read waited").toBeNull();
      return JSON.parse(child.stdout.trim()) as unknown;
    };
    // A folder under a record's name, on every platform.
    mkdirSync(at("d"));
    expect(readApart()).toBe("malformed");
    rmSync(at("d"), { recursive: true });
    if (process.platform === "win32") return;
    // A named pipe with no writer: never opened to wait on.
    expect(spawnSync("/usr/bin/mkfifo", [at("a")]).status).toBe(0);
    expect(readApart()).toBe("malformed");
    rmSync(at("a"));
    // A link to a well-formed record, and a record larger than any time.
    const elsewhere = join(folder, "elsewhere");
    writeFileSync(elsewhere, new Date(1_000).toISOString());
    symlinkSync(elsewhere, at("c"));
    expect(readApart()).toBe("malformed");
    rmSync(at("c"));
    writeFileSync(at("b"), `${new Date(1_000).toISOString()}${" ".repeat(100)}`);
    expect(readApart()).toBe("malformed");
    rmSync(at("b"));
    // A regular record of the right size reads as its time.
    writeFileSync(at("e"), new Date(1_000).toISOString());
    expect(readApart()).toEqual({ at: 1_000 });
  });

  it("F-644 term 5: the cleanup after a find removes only the records listed before the look began: one another copy published during it stays", async () => {
    const folder = tempDir("set-up-snapshot-");
    const record = startRecord(folder);
    const other = startRecord(folder);
    expect(record.reserve(1_000)).not.toBeNull();
    const setUps = new ClaudeCodeSetUps();
    const look = lookThenClean(setUps, record, async () => {
      // While the look runs, the earlier record goes and another copy reserves anew.
      other.remove(other.names());
      expect(other.reserve(2_000)).not.toBeNull();
      return found("signed-out");
    });
    await look();
    expect(other.read()).toEqual({ at: 2_000 });
    // A record listed before the look, and still there, goes.
    const listedOnly = startRecord(tempDir("set-up-snapshot-"));
    expect(listedOnly.reserve(3_000)).not.toBeNull();
    await lookThenClean(setUps, listedOnly, async () => found("signed-out"))();
    expect(listedOnly.read()).toBeNull();
  });

  it("F-644 term 5: a release never removes a record another copy put there while the release was under way", () => {
    const folder = tempDir("set-up-race-");
    let during: (() => void) | null = null;
    const unlinkThen = (path: string) => {
      const now = during;
      during = null;
      now?.();
      rmSync(path, { force: true });
    };
    const a = startRecord(folder, { unlink: unlinkThen });
    const b = startRecord(folder);
    const mine = a.reserve(1_000)!;
    // While A releases its record, another copy clears what it found and reserves anew.
    during = () => {
      b.remove(b.names());
      expect(b.reserve(2_000)).not.toBeNull();
    };
    a.release(mine);
    expect(b.read()).toEqual({ at: 2_000 });
  });

  it("F-644 term 5: the cleanup after a find never removes a record another copy put there while it was under way", () => {
    const folder = tempDir("set-up-race-");
    let during: (() => void) | null = null;
    const unlinkThen = (path: string) => {
      const now = during;
      during = null;
      now?.();
      rmSync(path, { force: true });
    };
    const finder = startRecord(folder, { unlink: unlinkThen });
    const b = startRecord(folder);
    const c = startRecord(folder);
    expect(c.reserve(1_000)).not.toBeNull();
    // While the finder clears what it listed, another copy clears it too and B reserves anew.
    const listed = finder.names();
    during = () => {
      c.remove(c.names());
      expect(b.reserve(2_000)).not.toBeNull();
    };
    finder.remove(listed);
    expect(b.read()).toEqual({ at: 2_000 });
  });

  it("F-644: the record's release and the free slot never depend on the attempt's folder being removed, and nothing is left unhandled", async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => void unhandled.push(reason);
    process.on("unhandledRejection", listen);
    try {
      const made = setUpHost();
      made.host.installer.remove = () => {
        throw new Error("the folder is busy");
      };
      const setUps = new ClaudeCodeSetUps();
      expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: true });
      made.installs[0]!.end(normal(1));
      await settle();
      await settle();
      expect(made.record.value).toBeNull();
      expect(await setUps.state(made.host, page)).toEqual({
        phase: "unfinished",
        retry: true,
        cause: null,
      });
      expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: true });
      // Before any start too: the slot is freed for the next press.
      const before = setUpHost();
      before.host.installer.remove = made.host.installer.remove;
      const start = before.host.installer.start;
      before.host.installer.start = () => {
        throw new Error("refusing a command Set up doesn't start");
      };
      const other = new ClaudeCodeSetUps();
      expect(await other.setUp(STAMP, before.host, page)).toEqual({ started: false });
      before.host.installer.start = start;
      expect(await other.setUp(STAMP, before.host, page)).toEqual({ started: true });
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listen);
    }
  });
});
