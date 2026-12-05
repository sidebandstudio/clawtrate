// Set up installs Claude Code (#1657), on the desktop host: the fetch, the attempt's own folder and
// script, the start record, the lock every copy of the app shares, the start and the check that
// lets only it through, and what the card says from what the app saw. The published installer is
// never fetched or run here, nor anything of Claude Code's: the host gets a fetch, a start and a
// look of the test's own, and a spawn that starts nothing. `lockf` itself is run only with an inert
// `sleep` of the test's own, in a temporary folder. No process is ever signalled.
import { parseBridgeCommand, type ClaudeCodeCheck, type ConnectionState } from "@clawtrate/core";
import { spawn as nodeSpawn, type ChildProcess, type spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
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
  claudeCodeInstallStarter,
  fetchInstaller,
  INSTALLER_MAX_BYTES,
  installLockFile,
  installRequest,
  LOCKF,
  prepareAttempt,
  startRecord,
  type ClaudeCodeInstallChild,
  type ClaudeCodeInstallRequest,
  type InstallEnd,
  type InstallerGet,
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

/** A record kept in memory, as the app's own file would be. */
function memoryRecord(): StartRecord & { value: { at: number } | "malformed" | null } {
  const record = {
    value: null as { at: number } | "malformed" | null,
    read: () => record.value,
    write: (at: number) => void (record.value = { at }),
    remove: () => void (record.value = null),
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
  const at = { proved: true, time: 1_000_000, fetches: 0, looks: 0 };
  const events: string[] = [];
  const started: ClaudeCodeInstallRequest[] = [];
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
    lockUsable: async () => options.lock ?? true,
    fetch: async () => {
      at.fetches++;
      events.push("fetch");
      return new TextEncoder().encode("#!/bin/bash\necho a stand-in\n");
    },
    prepare: async () => `${ROOT}/attempt-Fake0${++attempts}/install.sh`,
    request: (script) => installRequest(LOCK, script, HOME, "en_US.UTF-8"),
    start: (request) => {
      events.push(`start with the record ${record.value === null ? "absent" : "written"}`);
      started.push(request);
      const install = fakeInstall();
      installs.push(install);
      return install;
    },
    record: {
      read: () => record.read(),
      write: (time) => {
        events.push("record");
        record.write(time);
      },
      remove: () => record.remove(),
    },
    removeAttempt: (script) => void removed.push(script),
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

  it("F-644 term 2, 8: it is exactly lockf -k -s -t 0 with the shared lock, then bash and this attempt's script, every stream ignored, in the app's own group, no shell", () => {
    const { fake, calls } = spy();
    claudeCodeInstallStarter(LOCK, ROOT, fake)(installRequest(LOCK, SCRIPT, HOME, "en_US.UTF-8"));
    expect(calls).toEqual([
      {
        command: "/usr/bin/lockf",
        args: ["-k", "-s", "-t", "0", LOCK, "/bin/bash", SCRIPT],
        options: {
          cwd: `${ROOT}/attempt-AbC123`,
          env: { HOME, LANG: "en_US.UTF-8", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
          stdio: ["ignore", "ignore", "ignore"],
          detached: false,
          shell: false,
        },
      },
    ]);
  });

  it("F-644 term 2: the lock is one fixed file under the person's home, the same for every copy of the app, whatever its own folder", () => {
    expect(installLockFile("/h/someone")).toBe(
      "/h/someone/Library/Application Support/Clawtrate/claude-code-install.lock",
    );
    // Not in an app's own data folder: the same for a build or channel with another one.
    expect(installRequest(LOCK, SCRIPT, HOME, "C").args[4]).toBe(LOCK);
  });

  it("F-644 term 9: each near miss is refused before anything starts", () => {
    const { fake, calls } = spy();
    const start = claudeCodeInstallStarter(LOCK, ROOT, fake);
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
    expect(calls).toEqual([]);
    expect(() => claudeCodeInstallCheck(LOCK, ROOT)(good)).not.toThrow();
  });

  it("F-644 term 1: nothing ends an install: it has no way to, and the code that starts it signals nothing", () => {
    const { fake, children } = spy();
    const install = claudeCodeInstallStarter(
      LOCK,
      ROOT,
      fake,
    )(installRequest(LOCK, SCRIPT, HOME, "C"));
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

  it("F-644 term 2: with the real lockf and an inert sleep of the test's own, a second start that can't take the lock runs nothing and exits 75", async () => {
    const folder = tempDir("set-up-lock-");
    const lock = join(folder, "the.lock");
    const marker = join(folder, "ran");
    const first = nodeSpawn(LOCKF, ["-k", "-s", "-t", "0", lock, "/bin/sleep", "2"], {
      stdio: "ignore",
    });
    await vi.waitFor(() => expect(existsSync(lock)).toBe(true));
    await new Promise((done) => setTimeout(done, 200));
    const second = nodeSpawn(LOCKF, ["-k", "-s", "-t", "0", lock, "/usr/bin/touch", marker], {
      stdio: "ignore",
    });
    const code = await new Promise<number | null>((done) => second.once("exit", done));
    expect(code).toBe(75);
    expect(existsSync(marker)).toBe(false);
    await new Promise((done) => first.once("exit", done));
    // Kept between runs, the same file.
    const inode = statSync(lock).ino;
    const third = nodeSpawn(LOCKF, ["-k", "-s", "-t", "0", lock, "/usr/bin/touch", marker], {
      stdio: "ignore",
    });
    expect(await new Promise((done) => third.once("exit", done))).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(statSync(lock).ino).toBe(inode);
  });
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
      let hops = 0;
      // Each hop takes 40 of the 100: the second can't finish.
      const get: InstallerGet = (url, signal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
          setTimeout(() => {
            hops++;
            resolve({
              status: hops === 1 ? 302 : 200,
              location: hops === 1 ? "https://downloads.claude.ai/install.sh" : null,
              body: (async function* () {
                await new Promise((done) => setTimeout(done, 40));
                yield new Uint8Array(1);
              })(),
              close: () => {},
            });
          }, 40);
        });
      const fetching = fetchInstaller(get, 100).catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(200);
      expect(await fetching).toMatch(/took too long/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("F-644 term 7: written to a file this attempt creates, in a new 0700 folder of the app's own", async () => {
    const root = join(tempDir("set-up-root-"), "claude-code-install");
    const script = await prepareAttempt(root, bytes("#!/bin/bash\n"));
    expect(script).toMatch(new RegExp(`^${root}/attempt-[A-Za-z0-9]{6}/install\\.sh$`));
    expect(statSync(join(script, "..")).mode & 0o777).toBe(0o700);
    expect(statSync(script).mode & 0o777).toBe(0o600);
    expect(readFileSync(script, "utf8")).toBe("#!/bin/bash\n");
    // Another attempt gets a folder of its own.
    expect(join(await prepareAttempt(root, bytes("x")), "..")).not.toBe(join(script, ".."));
  });

  it("F-644 term 5: the start record holds the start time and nothing else; anything else is malformed", () => {
    const folder = tempDir("set-up-record-");
    const record = startRecord(folder);
    expect(record.read()).toBeNull();
    record.write(1_700_000_000_000);
    expect(readFileSync(join(folder, "claude-code-install-started"), "utf8")).toBe(
      "2023-11-14T22:13:20.000Z",
    );
    expect(record.read()).toEqual({ at: 1_700_000_000_000 });
    writeFileSync(join(folder, "claude-code-install-started"), "yesterday-ish");
    expect(record.read()).toBe("malformed");
    record.remove();
    expect(record.read()).toBeNull();
  });
});

describe("Set up on the desktop host", () => {
  it("F-644 term 8: right before the start, with no wait after: a fresh look that finds nothing, then the record, then the start", async () => {
    const made = setUpHost();
    const setUps = new ClaudeCodeSetUps();
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: true });
    expect(made.events).toEqual(["fetch", "look", "record", "start with the record written"]);
    expect(made.started[0]!.args).toEqual([
      "-k",
      "-s",
      "-t",
      "0",
      LOCK,
      BASH,
      `${ROOT}/attempt-Fake01/install.sh`,
    ]);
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

  it("F-644 term 7: a fetch that fails starts nothing and is said; Try again is offered", async () => {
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
  });

  it("F-644: no room on this Mac for the attempt starts nothing and is said; Try again is offered", async () => {
    const made = setUpHost();
    made.host.prepare = async () => {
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
    expect(await setUps.state(made.host, page)).toEqual({
      phase: "unfinished",
      retry: true,
      cause: { kind: "other" },
    });
    expect(await setUps.setUp(STAMP, made.host, page)).toEqual({ started: true });
    expect(made.started).toHaveLength(2);
    // Its start couldn't take the lock: another copy's install holds it, and nothing of this ran.
    made.installs[1]!.end(normal(75));
    await settle();
    expect(made.removed).toHaveLength(2);
    expect(await setUps.state(made.host, page)).toEqual({ phase: "installing" });
  });

  it("F-644 term 5: an end that wasn't normal fails closed: its record and script stay, no start is offered, and Try again never is", async () => {
    for (const end of [
      { code: null, signal: "SIGKILL", started: true },
      { code: 70, signal: null, started: true },
    ]) {
      const made = setUpHost();
      const setUps = new ClaudeCodeSetUps();
      await setUps.setUp(STAMP, made.host, page);
      made.installs[0]!.end(end);
      await settle();
      expect(made.removed).toEqual([]);
      expect(made.record.value).not.toBeNull();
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
    setUps.found(made.host.record);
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
    made.host.start = () => {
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
