// Sign in to Claude Code on this Mac (#1657), on the desktop host: one attempt across windows,
// started only right after a look that found the very install signed out, apart from the runner
// that reads the two questions' answers, with nothing of it read and every stream ignored, and
// ended by its own handle however the wait ends. The real program is never started here: the
// starter is handed a spawn of the test's own, which starts nothing, and the host a look and a
// starter of the test's own. No process is ever signalled.
import { parseBridgeCommand, type ClaudeCodeCheck, type ConnectionState } from "@clawtrate/core";
import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  answerClaudeCodeSignIn,
  ClaudeCodeLooks,
  ClaudeCodeSignIns,
  SIGN_IN_DEADLINE_MS,
  SIGN_IN_LIMIT_MS,
  SIGN_IN_LOOK_MS,
  type ClaudeCodeSignInHost,
} from "../src/main/claude-code-sign-in.ts";
import { ELSEWHERE } from "../src/main/claude-code-commands.ts";
import {
  CLAUDE_CODE_SIGN_IN,
  claudeCodeRequestCheck,
  claudeCodeSignInCheck,
  claudeCodeSignInStarter,
  type ClaudeCodeFound,
  type ClaudeCodeSignInChild,
  type ClaudeCodeSignInRequest,
} from "../src/setup/claude-code.ts";
import { STOP_GRACE_MS } from "../src/setup/programs.ts";

const HOME = "/var/empty/someone";
const FOLDER = "/var/empty/app/claude-code-check";
const PROGRAM = "/opt/homebrew/bin/claude";
const ENV = { HOME, LANG: "en_US.UTF-8", NO_COLOR: "1", PATH: "/opt/homebrew/bin:/usr/bin:/bin" };
const REQUEST: ClaudeCodeSignInRequest = {
  program: PROGRAM,
  args: CLAUDE_CODE_SIGN_IN,
  env: ENV,
  cwd: FOLDER,
};
const STAMP = { gatewayId: "gateway-a", target: 1 };

/** A promise the test settles when it chooses. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

const checkOf = (status: ClaudeCodeCheck["status"]): ClaudeCodeCheck => ({
  status,
  version: status === "not-found" ? null : "2.1.120",
  plan: status === "plan" ? "max" : null,
});
/** A look's answer: the install that gave it, as the host's own finder would hand it. */
const found = (
  status: ClaudeCodeCheck["status"],
  signIn: ClaudeCodeSignInRequest | null = REQUEST,
): ClaudeCodeFound => ({ check: checkOf(status), signIn: status === "not-found" ? null : signIn });

/** A started sign-in of the test's own: it runs until the test ends it or the host does. */
type FakeChild = ClaudeCodeSignInChild & { exit(): void; ends: number };
function fakeChild(): FakeChild {
  const exited = deferred();
  let running = true;
  const child: FakeChild = {
    exited: exited.promise,
    running: () => running,
    ends: 0,
    exit: () => {
      running = false;
      exited.resolve();
    },
    // As the real one: the same answer for every call, and it ends the program once.
    end: () =>
      (ending ??= (async () => {
        child.ends++;
        child.exit();
        await exited.promise;
        return true;
      })()),
  };
  let ending: Promise<boolean> | null = null;
  return child;
}

/**
 * A host of the test's own: its looks answer from `answers` in turn (the last one again after
 * that), or as `look` says; its starter records what it was asked and starts a fake.
 */
function signInHost(
  options: {
    answers?: ClaudeCodeFound[];
    look?: () => Promise<ClaudeCodeFound>;
    /** Between looks: at once, the clock moving on, unless the test holds it. */
    sleep?: (ms: number) => Promise<void>;
    /** The ten minutes: on the test's clock, which the sleep moves, unless the test holds it. */
    deadline?: ClaudeCodeSignInHost["deadline"];
  } = {},
) {
  const state = {
    connection: {
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:18789",
      gatewayId: "gateway-a",
      target: 1,
    } as ConnectionState,
  };
  const at = { proved: true, time: 0, looks: 0, looking: 0, most: 0, deadline: 0 };
  const started: ClaudeCodeSignInRequest[] = [];
  const children: FakeChild[] = [];
  const events: string[] = [];
  const answers = [...(options.answers ?? [found("signed-out")])];
  const look = async () => {
    at.looks++;
    at.looking++;
    at.most = Math.max(at.most, at.looking);
    events.push("look");
    try {
      if (options.look) return await options.look();
      await Promise.resolve();
      return answers.length > 1 ? answers.shift()! : answers[0]!;
    } finally {
      at.looking--;
    }
  };
  const host: ClaudeCodeSignInHost = {
    find: look,
    looks: new ClaudeCodeLooks(),
    start: (request) => {
      // Nothing else looks while it starts.
      events.push(`start with ${at.looking} looking`);
      started.push(request);
      const child = fakeChild();
      children.push(child);
      return child;
    },
    client: {
      state,
      gatewayOnThisMac: () => at.proved && state.connection.status === "connected",
    },
    sleep:
      options.sleep ??
      (async (ms) => {
        at.time += ms;
        if (due && at.time >= due.at) due.done();
        await Promise.resolve();
      }),
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    deadline:
      options.deadline ??
      ((ms, done) => {
        at.deadline = ms;
        due = { at: at.time + ms, done };
        return () => (due = null);
      }),
  };
  let due: { at: number; done: () => void } | null = null;
  const listeners = new Set<() => void>();
  /** The connection changes as the client's does: its listeners are told at once. */
  const change = (connection: Partial<ConnectionState>, proved = at.proved) => {
    state.connection = { ...state.connection, ...connection };
    at.proved = proved;
    for (const listener of [...listeners]) listener();
  };
  return { host, state, at, started, children, events, change, listeners };
}

const page = () => true;
const nothingRunning = (children: FakeChild[], signIns: ClaudeCodeSignIns) => {
  for (const child of children) expect(child.running()).toBe(false);
  expect(signIns.left()).toBe(0);
};

describe("the start of Claude Code's sign-in", () => {
  /** A spawn of the test's own: it starts nothing, and records what it was asked and every signal. */
  function spy() {
    const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
    const signals: string[] = [];
    const children: EventEmitter[] = [];
    const fake = ((command: string, args: string[], options: Record<string, unknown>) => {
      calls.push({ command, args, options });
      const child = Object.assign(new EventEmitter(), {
        stdout: null,
        stderr: null,
        stdin: null,
        kill: (signal: string) => {
          signals.push(signal);
          return true;
        },
      });
      children.push(child);
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;
    return { fake, calls, signals, children };
  }

  it("F-644: Sign in starts the program a look found, with its sign-in alone, every stream ignored, in the app's own group, no shell, in the questions' folder with their variables", () => {
    const { fake, calls } = spy();
    claudeCodeSignInStarter(FOLDER, HOME, fake)(REQUEST);
    expect(calls).toEqual([
      {
        command: PROGRAM,
        args: ["auth", "login"],
        options: {
          cwd: FOLDER,
          env: ENV,
          stdio: ["ignore", "ignore", "ignore"],
          detached: false,
          shell: false,
        },
      },
    ]);
  });

  it("F-644: the starter starts nothing but Claude Code's own auth login, with no flag, of an install its installers put there, with only its variables, in its own folder", () => {
    const { fake, calls } = spy();
    const start = claudeCodeSignInStarter(FOLDER, HOME, fake);
    for (const args of [
      ["--version"],
      ["auth", "status", "--json"],
      ["auth", "login", "--console"],
      ["auth", "login", "--sso"],
      ["setup-token"],
      ["auth", "logout"],
      ["-p", "hello"],
    ])
      expect(() => start({ ...REQUEST, args })).toThrow(
        "refusing a command Claude Code's sign-in doesn't start",
      );
    for (const program of ["/opt/homebrew/bin/claudette", "/bin/sh", "claude", "/tmp/claude"])
      expect(() => start({ ...REQUEST, program })).toThrow(
        "refusing a command Claude Code's sign-in doesn't start",
      );
    for (const env of [
      { ...ENV, ANTHROPIC_API_KEY: "a-key" },
      { ...ENV, BROWSER: "/bin/sh" },
      { ...ENV, HOME: "/var/empty/\nsomeone" },
    ])
      expect(() => start({ ...REQUEST, env })).toThrow(
        "refusing an environment variable Claude Code's sign-in doesn't pass",
      );
    for (const cwd of [HOME, "/", "/var/empty/app"])
      expect(() => start({ ...REQUEST, cwd })).toThrow(
        "refusing a program outside Claude Code's check's own folder",
      );
    expect(calls).toEqual([]);
  });

  it("F-644: the runner that reads the questions' answers never runs the sign-in, and the sign-in's check never lets a question through", () => {
    const questions = claudeCodeRequestCheck(FOLDER, HOME);
    expect(() =>
      questions({ ...REQUEST, timeoutMs: 1_000, maxBytes: 1_000, args: CLAUDE_CODE_SIGN_IN }),
    ).toThrow("refusing a command Claude Code's check doesn't run");
    const signIn = claudeCodeSignInCheck(FOLDER, HOME);
    expect(() => signIn(REQUEST)).not.toThrow();
    expect(() => signIn({ ...REQUEST, args: ["auth", "status", "--json"] })).toThrow();
  });

  it("F-644: ended by its own handle: asked to stop, killed only after the grace if it is still running; never a group, a pid or a name", async () => {
    vi.useFakeTimers();
    const kill = vi.spyOn(process, "kill");
    try {
      const { fake, signals, children } = spy();
      const child = claudeCodeSignInStarter(FOLDER, HOME, fake)(REQUEST);
      expect(child.running()).toBe(true);
      const ending = child.end();
      expect(signals).toEqual(["SIGTERM"]);
      await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
      expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
      children[0]!.emit("exit", null, "SIGKILL");
      await ending;
      expect(child.running()).toBe(false);
      // Ended already: nothing more is sent.
      await child.end();
      expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
      // One that ends within the grace is never killed.
      const second = spy();
      const quick = claudeCodeSignInStarter(FOLDER, HOME, second.fake)(REQUEST);
      const ended = quick.end();
      second.children[0]!.emit("exit", 0, null);
      await ended;
      await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
      expect(second.signals).toEqual(["SIGTERM"]);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
      vi.useRealTimers();
    }
  });

  it("F-644: a signal that couldn't be sent to a running program is not its end: it is still the host's, and its end says so", async () => {
    vi.useFakeTimers();
    try {
      const { fake, signals, children } = spy();
      const child = claudeCodeSignInStarter(FOLDER, HOME, fake)(REQUEST);
      const running = children[0]! as EventEmitter & { pid?: number; kill: (s: string) => boolean };
      // Started: it has its pid (the test's own number; nothing is ever signalled).
      running.pid = 4_000_000;
      running.kill = (signal: string) => {
        signals.push(signal);
        running.emit("error", new Error("kill EPERM"));
        return false;
      };
      let settled: boolean | null = null;
      const ending = child.end().then((seen) => (settled = seen));
      await vi.advanceTimersByTimeAsync(0);
      expect(child.running()).toBe(true);
      await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
      expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
      expect(child.running()).toBe(true);
      await vi.advanceTimersByTimeAsync(STOP_GRACE_MS);
      await ending;
      // Answered, without its exit: not ended.
      expect(settled).toBe(false);
      expect(child.running()).toBe(true);
      // The same answer for a second ask, and no further signal.
      expect(await child.end()).toBe(false);
      expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
      running.emit("exit", 0, null);
      await child.exited;
      expect(child.running()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("F-644: one that couldn't start has nothing to end", async () => {
    const { fake, signals, children } = spy();
    const child = claudeCodeSignInStarter(FOLDER, HOME, fake)(REQUEST);
    children[0]!.emit("error", new Error("ENOENT"));
    await child.exited;
    await child.end();
    expect(signals).toEqual([]);
  });

  it("F-644: the sign-in's code signals nothing but its own child: no process group, no pid of its own reckoning, no name", () => {
    for (const path of ["../src/main/claude-code-sign-in.ts", "../src/setup/claude-code.ts"]) {
      const source = readFileSync(new URL(path, import.meta.url), "utf8");
      expect(source).not.toMatch(/process\.kill|kill\(\s*-|detached:\s*true|pkill|killall/);
    }
  });
});

describe("what the page sends for Sign in", () => {
  it("F-644: only its stamp crosses: a program, arguments, a folder or variables the page adds are dropped", () => {
    for (const type of ["signInClaudeCode", "cancelClaudeCodeSignIn"] as const)
      expect(
        parseBridgeCommand({
          type,
          stamp: STAMP,
          program: "/bin/sh",
          args: ["-c", "echo"],
          env: { BROWSER: "/bin/sh" },
          cwd: "/",
        }),
      ).toEqual({ type, stamp: STAMP });
  });

  it("F-644: the host starts what its own look found, whatever the page sent", async () => {
    const { host, started } = signInHost({ answers: [found("signed-out"), found("plan")] });
    const command = parseBridgeCommand({
      type: "signInClaudeCode",
      stamp: STAMP,
      program: "/bin/sh",
    });
    expect(
      await answerClaudeCodeSignIn(
        command as { type: "signInClaudeCode"; stamp: typeof STAMP },
        new ClaudeCodeSignIns(),
        host,
        page,
      ),
    ).toEqual({ ended: "found" });
    expect(started).toEqual([REQUEST]);
  });
});

describe("Sign in on the desktop host", () => {
  it("F-644: the found plan ends the wait, by a look, and the program is ended by its handle", async () => {
    const { host, started, children, at } = signInHost({
      answers: [found("signed-out"), found("signed-out"), found("plan")],
    });
    const signIns = new ClaudeCodeSignIns();
    expect(await signIns.signIn(STAMP, host, page)).toEqual({ ended: "found" });
    expect(started).toHaveLength(1);
    expect(at.looks).toBe(3);
    expect(children[0]!.ends).toBe(1);
    nothingRunning(children, signIns);
  });

  it("F-644: one press, one program, across two windows: a press while one is reserved or running starts nothing and ends with it", async () => {
    const first = deferred<ClaudeCodeFound>();
    let looks = 0;
    const { host, started, children } = signInHost({
      // Before each start, signed out (the first held); after it, the plan.
      look: () =>
        ++looks === 1
          ? first.promise
          : Promise.resolve(found(looks % 2 === 1 ? "signed-out" : "plan")),
    });
    const signIns = new ClaudeCodeSignIns();
    const windowA = () => true;
    const windowB = () => true;
    // Both pressed before the look that comes before the start has answered.
    const a = signIns.signIn(STAMP, host, windowA);
    const b = signIns.signIn(STAMP, host, windowB);
    const again = signIns.signIn(STAMP, host, windowA);
    first.resolve(found("signed-out"));
    expect(await Promise.all([a, b, again])).toEqual([
      { ended: "found" },
      { ended: "found" },
      { ended: "found" },
    ]);
    expect(started).toHaveLength(1);
    // One look before the start, one that found the plan: none for the presses that joined.
    expect(looks).toBe(2);
    nothingRunning(children, signIns);
    // Once it is over, a press starts one again.
    expect(await signIns.signIn(STAMP, host, windowB)).toEqual({ ended: "found" });
    expect(started).toHaveLength(2);
  });

  it("F-644: right before the start, a page gone, a proof gone, another gateway, or a look that doesn't find this install signed out starts nothing", async () => {
    type Case = {
      name: string;
      answer: ClaudeCodeFound;
      during?: (h: ReturnType<typeof signInHost>, gone: { page: boolean }) => void;
    };
    const cases: Case[] = [
      ...(["plan", "other", "not-found", "unknown", "unavailable"] as const).map((status) => ({
        name: status,
        answer: found(status),
      })),
      {
        name: "signed out, no install named",
        answer: { check: checkOf("signed-out"), signIn: null },
      },
      {
        name: "page gone",
        answer: found("signed-out"),
        during: (_h, gone) => void (gone.page = true),
      },
      {
        name: "proof gone",
        answer: found("signed-out"),
        during: (h) => void (h.at.proved = false),
      },
      {
        name: "another gateway",
        answer: found("signed-out"),
        during: (h) =>
          void (h.state.connection = { ...h.state.connection, gatewayId: "gateway-b" }),
      },
      {
        name: "another target",
        answer: found("signed-out"),
        during: (h) => void (h.state.connection = { ...h.state.connection, target: 2 }),
      },
    ];
    for (const each of cases) {
      const gone = { page: false };
      const answer = deferred<ClaudeCodeFound>();
      const made = signInHost({ look: () => answer.promise });
      const signIns = new ClaudeCodeSignIns();
      const end = signIns.signIn(STAMP, made.host, () => !gone.page);
      // What changes while the look runs, right before the start.
      await vi.waitFor(() => expect(made.at.looks).toBe(1));
      each.during?.(made, gone);
      answer.resolve(each.answer);
      expect({ case: each.name, end: await end }).toEqual({
        case: each.name,
        end: { ended: "not-started" },
      });
      expect(made.started).toEqual([]);
    }
  });

  it("F-644: the start is refused where the host can't look, for another page, without proof or for another gateway, and nothing is looked at", async () => {
    for (const change of ["no look", "page", "proof", "gateway", "unnamed"] as const) {
      const made = signInHost();
      if (change === "no look") made.host.find = null;
      if (change === "proof") made.at.proved = false;
      const stamp =
        change === "gateway"
          ? { ...STAMP, gatewayId: "gateway-b" }
          : change === "unnamed"
            ? { ...STAMP, gatewayId: null }
            : STAMP;
      await expect(
        new ClaudeCodeSignIns().signIn(stamp, made.host, () => change !== "page"),
      ).rejects.toThrow(ELSEWHERE);
      expect(made.at.looks).toBe(0);
      expect(made.started).toEqual([]);
    }
  });

  it("F-644: looks run one at a time, the page's among them, and none while the program starts", async () => {
    const held = deferred();
    let looks = 0;
    const made = signInHost({
      look: async () => {
        looks++;
        if (looks === 1) await held.promise;
        return looks >= 3 ? found("plan") : found("signed-out");
      },
    });
    const signIns = new ClaudeCodeSignIns();
    const end = signIns.signIn(STAMP, made.host, page);
    // The page's own check, asked while Sign in's look is out: it waits its turn.
    const pageCheck = made.host.looks.run(made.host.find!);
    await Promise.resolve();
    expect(made.at.looking).toBe(1);
    held.resolve();
    await end;
    await pageCheck;
    expect(made.at.most).toBe(1);
    expect(made.events.filter((each) => each.startsWith("start"))).toEqual([
      "start with 0 looking",
    ]);
    // The page's check came after the start, not between the look and it.
    expect(made.events.slice(0, 3)).toEqual(["look", "start with 0 looking", "look"]);
  });

  it("F-644: the wait's own looks take their turn too: a page's check never runs beside one", async () => {
    const poll = deferred();
    let looks = 0;
    const made = signInHost({
      look: async () => {
        looks++;
        if (looks === 2) await poll.promise;
        return looks >= 3 ? found("plan") : found("signed-out");
      },
    });
    const signIns = new ClaudeCodeSignIns();
    const end = signIns.signIn(STAMP, made.host, page);
    // The wait's first look is out; the page asks meanwhile.
    await vi.waitFor(() => expect(looks).toBe(2));
    const pageCheck = made.host.looks.run(made.host.find!);
    await new Promise((done) => setTimeout(done, 10));
    expect(made.at.most).toBe(1);
    expect(looks).toBe(2);
    poll.resolve();
    await pageCheck;
    await end;
    expect(made.at.most).toBe(1);
  });

  it("F-644: the program's end with no plan is not finished, after one more look; its end never says found by itself", async () => {
    const step = deferred();
    const made = signInHost({ sleep: () => step.promise });
    const signIns = new ClaudeCodeSignIns();
    const end = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(made.children).toHaveLength(1));
    const looksBefore = made.at.looks;
    made.children[0]!.exit();
    expect(await end).toEqual({ ended: "unfinished" });
    expect(made.at.looks).toBe(looksBefore + 1);
    nothingRunning(made.children, signIns);
    // The same end, and a look then that finds the plan: found, by the look.
    const later = signInHost({
      answers: [found("signed-out"), found("plan")],
      sleep: () => new Promise(() => {}),
    });
    const second = new ClaudeCodeSignIns();
    const ended = second.signIn(STAMP, later.host, page);
    await vi.waitFor(() => expect(later.children).toHaveLength(1));
    later.children[0]!.exit();
    expect(await ended).toEqual({ ended: "found" });
  });

  it("F-644: ten minutes at most, whatever the program does: then not finished, and the program is ended", async () => {
    const made = signInHost();
    const signIns = new ClaudeCodeSignIns();
    expect(await signIns.signIn(STAMP, made.host, page)).toEqual({ ended: "unfinished" });
    // Ended early enough that its stop, a grace and a kill with a grace, are within the ten minutes.
    expect(SIGN_IN_DEADLINE_MS + 2 * STOP_GRACE_MS).toBe(SIGN_IN_LIMIT_MS);
    expect(made.at.deadline).toBe(SIGN_IN_DEADLINE_MS);
    // One look before the start, then one every five seconds until then.
    expect(made.at.looks).toBe(Math.ceil(SIGN_IN_DEADLINE_MS / SIGN_IN_LOOK_MS));
    expect(made.children[0]!.ends).toBe(1);
    nothingRunning(made.children, signIns);
  });

  it("F-644: Cancel ends the wait at once, and a look or an end that comes after it changes nothing", async () => {
    const late = deferred<ClaudeCodeFound>();
    let looks = 0;
    const made = signInHost({
      look: () => (++looks === 1 ? Promise.resolve(found("signed-out")) : late.promise),
    });
    const signIns = new ClaudeCodeSignIns();
    const end = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(looks).toBe(2));
    // Cancelled while a look is out; that look then finds the plan.
    signIns.cancel(STAMP, page);
    late.resolve(found("plan"));
    expect(await end).toEqual({ ended: "cancelled" });
    nothingRunning(made.children, signIns);
    // A late end of the program changes nothing either.
    made.children[0]!.exit();
    expect(await end).toEqual({ ended: "cancelled" });
  });

  it("F-644: Cancel from another page, or for another gateway, ends nothing", async () => {
    const step = deferred();
    const made = signInHost({
      answers: [found("signed-out"), found("plan")],
      sleep: () => step.promise,
    });
    const signIns = new ClaudeCodeSignIns();
    const end = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(made.children).toHaveLength(1));
    signIns.cancel(STAMP, () => false);
    signIns.cancel({ ...STAMP, gatewayId: "gateway-b" }, page);
    expect(signIns.left()).toBe(1);
    step.resolve();
    expect(await end).toEqual({ ended: "found" });
  });

  it("F-644: the page, the proof or the gateway gone ends the wait and the program; a lost connection too, the same gateway's included", async () => {
    for (const change of ["page", "proof", "unnamed", "gateway", "target"] as const) {
      const gone = { page: false };
      const step = deferred();
      const made = signInHost({ sleep: () => step.promise });
      const signIns = new ClaudeCodeSignIns();
      const end = signIns.signIn(STAMP, made.host, () => !gone.page);
      await vi.waitFor(() => expect(made.children).toHaveLength(1));
      if (change === "page") gone.page = true;
      if (change === "proof") made.at.proved = false;
      // A connection lost: the gateway's name not read again yet, the same gateway's or not.
      if (change === "unnamed")
        made.state.connection = { ...made.state.connection, gatewayId: null };
      if (change === "gateway")
        made.state.connection = { ...made.state.connection, gatewayId: "gateway-b" };
      if (change === "target") made.state.connection = { ...made.state.connection, target: 2 };
      step.resolve();
      expect({ change, end: await end }).toEqual({ change, end: { ended: "stopped" } });
      nothingRunning(made.children, signIns);
    }
  });

  it("F-644: the proof gone while a look is out: its answer is not taken, and the sign-in ends then", async () => {
    for (const [change, answer] of [
      ["proof", "plan"],
      ["unnamed", "plan"],
      ["proof", "signed-out"],
    ] as const) {
      const held = deferred<ClaudeCodeFound>();
      let looks = 0;
      const made = signInHost({
        look: () => (++looks === 1 ? Promise.resolve(found("signed-out")) : held.promise),
        // Only the first wait between looks passes: the end must come from the answer itself.
        sleep: () => (looks < 2 ? Promise.resolve() : new Promise(() => {})),
      });
      const signIns = new ClaudeCodeSignIns();
      const end = signIns.signIn(STAMP, made.host, page);
      await vi.waitFor(() => expect(looks).toBe(2));
      made.at.proved = false;
      if (change === "unnamed")
        made.state.connection = { ...made.state.connection, gatewayId: null };
      held.resolve(found(answer));
      expect({ change, answer, end: await end }).toEqual({
        change,
        answer,
        end: { ended: "stopped" },
      });
      nothingRunning(made.children, signIns);
    }
  });

  it("F-644: a look of the wait still in the queue when the proof goes, or the sign-in ends, is never made", async () => {
    for (const change of ["proof", "cancel"] as const) {
      const blocking = deferred();
      const made = signInHost({ answers: [found("signed-out"), found("plan")] });
      const signIns = new ClaudeCodeSignIns();
      const step = deferred();
      made.host.sleep = () => step.promise;
      const end = signIns.signIn(STAMP, made.host, page);
      await vi.waitFor(() => expect(made.children).toHaveLength(1));
      // The page's own check holds the queue; the wait's next look waits behind it.
      const pageCheck = made.host.looks.run(async () => blocking.promise);
      step.resolve();
      await new Promise((done) => setTimeout(done, 10));
      const before = made.at.looks;
      if (change === "proof") made.at.proved = false;
      else signIns.cancel(STAMP, page);
      blocking.resolve();
      await pageCheck;
      expect({ change, end: await end }).toEqual({
        change,
        end: { ended: change === "proof" ? "stopped" : "cancelled" },
      });
      await new Promise((done) => setTimeout(done, 10));
      expect(made.at.looks).toBe(before);
      nothingRunning(made.children, signIns);
    }
  });

  it("F-644: a Cancel that comes while the program is ending after a found plan wins: no caller is told found", async () => {
    const made = signInHost({ answers: [found("signed-out"), found("plan")] });
    const ending = deferred();
    const start = made.host.start;
    made.host.start = (request) => {
      const child = start(request) as FakeChild;
      const end = child.end;
      // Its end held, as a program that takes its grace to stop.
      child.end = async () => {
        await ending.promise;
        return end();
      };
      return child;
    };
    const signIns = new ClaudeCodeSignIns();
    const first = signIns.signIn(STAMP, made.host, page);
    const joined = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(made.at.looks).toBe(2));
    await new Promise((done) => setTimeout(done, 10));
    signIns.cancel(STAMP, page);
    ending.resolve();
    expect(await Promise.all([first, joined])).toEqual([
      { ended: "cancelled" },
      { ended: "cancelled" },
    ]);
    nothingRunning(made.children, signIns);
  });

  it("F-644: a plan found as the proof goes, while the program is ending, is not said", async () => {
    const made = signInHost({ answers: [found("signed-out"), found("plan")] });
    const ending = deferred();
    const start = made.host.start;
    made.host.start = (request) => {
      const child = start(request) as FakeChild;
      const end = child.end;
      child.end = async () => {
        await ending.promise;
        return end();
      };
      return child;
    };
    const signIns = new ClaudeCodeSignIns();
    const end = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(made.at.looks).toBe(2));
    await new Promise((done) => setTimeout(done, 10));
    made.at.proved = false;
    ending.resolve();
    expect(await end).toEqual({ ended: "stopped" });
  });

  it("F-644: a press cancelled while its first look waits in the queue never makes that look, and starts nothing", async () => {
    const blocking = deferred();
    const made = signInHost();
    const pageCheck = made.host.looks.run(async () => blocking.promise);
    const signIns = new ClaudeCodeSignIns();
    const end = signIns.signIn(STAMP, made.host, page);
    signIns.cancel(STAMP, page);
    expect(await end).toEqual({ ended: "cancelled" });
    blocking.resolve();
    await pageCheck;
    await new Promise((done) => setTimeout(done, 10));
    expect(made.at.looks).toBe(0);
    expect(made.started).toEqual([]);
  });

  it("F-644: Cancel, quit and the ten minutes end the program at once, while a look is still out; its late plan answer changes nothing", async () => {
    for (const how of ["cancel", "quit", "ten minutes"] as const) {
      const held = deferred<ClaudeCodeFound>();
      let looks = 0;
      let timeUp = () => {};
      const made = signInHost({
        look: () => (++looks === 1 ? Promise.resolve(found("signed-out")) : held.promise),
        deadline: (_ms, done) => {
          timeUp = done;
          return () => {};
        },
      });
      const signIns = new ClaudeCodeSignIns();
      const end = signIns.signIn(STAMP, made.host, page);
      await vi.waitFor(() => expect(looks).toBe(2));
      const stopping =
        how === "cancel"
          ? signIns.cancel(STAMP, page)
          : how === "quit"
            ? signIns.stopAndWait()
            : timeUp();
      // Ended while the look is still held open.
      await vi.waitFor(() => expect(made.children[0]!.ends).toBe(1));
      expect(made.at.looking).toBe(1);
      const ended = { cancel: "cancelled", quit: "stopped", "ten minutes": "unfinished" }[how];
      expect({ how, end: await end }).toEqual({ how, end: { ended } });
      await stopping;
      held.resolve(found("plan"));
      expect({ how, end: await end }).toEqual({ how, end: { ended } });
      nothingRunning(made.children, signIns);
    }
  });

  it("F-644: a press on another gateway ends the sign-in going on the first, and does nothing else: a fresh press starts its own", async () => {
    const step = deferred();
    const made = signInHost({ sleep: () => step.promise });
    const signIns = new ClaudeCodeSignIns();
    const first = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(made.children).toHaveLength(1));
    made.state.connection = { ...made.state.connection, gatewayId: "gateway-b" };
    const other = { ...STAMP, gatewayId: "gateway-b" };
    made.host.sleep = () => new Promise(() => {});
    expect(await signIns.signIn(other, made.host, page)).toEqual({ ended: "not-started" });
    expect(await first).toEqual({ ended: "stopped" });
    await new Promise((done) => setTimeout(done, 10));
    expect(made.children).toHaveLength(1);
    nothingRunning(made.children, signIns);
    // A fresh press on the second gateway starts its own.
    const second = signIns.signIn(other, made.host, page);
    await vi.waitFor(() => expect(made.children).toHaveLength(2));
    signIns.cancel(other, page);
    expect(await second).toEqual({ ended: "cancelled" });
    nothingRunning(made.children, signIns);
  });

  it("F-644: a press on another gateway, then Cancel there while the first is still ending: no program is ever started for it", async () => {
    const step = deferred();
    const made = signInHost({ sleep: () => step.promise });
    const ending = deferred();
    const start = made.host.start;
    made.host.start = (request) => {
      const child = start(request) as FakeChild;
      const end = child.end;
      // The first program takes its time to end.
      child.end = async () => {
        await ending.promise;
        return end();
      };
      return child;
    };
    const signIns = new ClaudeCodeSignIns();
    const first = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(made.children).toHaveLength(1));
    made.state.connection = { ...made.state.connection, gatewayId: "gateway-b" };
    const other = { ...STAMP, gatewayId: "gateway-b" };
    const second = signIns.signIn(other, made.host, page);
    signIns.cancel(other, page);
    ending.resolve();
    expect(await first).toEqual({ ended: "stopped" });
    expect(await second).toEqual({ ended: "not-started" });
    await new Promise((done) => setTimeout(done, 10));
    expect(made.started).toHaveLength(1);
    nothingRunning(made.children, signIns);
  });

  it("F-644: the connection lost while a look is out ends the sign-in then: the program is ended at the drop, and the same gateway back, with a plan answered, says nothing of it", async () => {
    for (const drop of ["proof", "unnamed", "target"] as const) {
      const held = deferred<ClaudeCodeFound>();
      let looks = 0;
      const made = signInHost({
        look: () => (++looks === 1 ? Promise.resolve(found("signed-out")) : held.promise),
      });
      const signIns = new ClaudeCodeSignIns();
      const end = signIns.signIn(STAMP, made.host, page);
      await vi.waitFor(() => expect(looks).toBe(2));
      // Dropped, as the client says it, while the look is held.
      if (drop === "proof") made.change({ status: "reconnecting" }, false);
      if (drop === "unnamed") made.change({ gatewayId: null });
      if (drop === "target") made.change({ target: 2 });
      // Ended at the drop, while the look is still out.
      await vi.waitFor(() => expect(made.children[0]!.ends).toBe(1));
      expect(made.at.looking).toBe(1);
      expect({ drop, end: await end }).toEqual({ drop, end: { ended: "stopped" } });
      // The same gateway back, then the look answers a plan: nothing of it is said.
      made.change({ status: "connected", gatewayId: "gateway-a", target: 1 }, true);
      held.resolve(found("plan"));
      expect({ drop, end: await end }).toEqual({ drop, end: { ended: "stopped" } });
      nothingRunning(made.children, signIns);
      expect(made.listeners.size).toBe(0);
    }
  });

  it("F-644: a watch the client refuses (its listeners full) leaves nothing reserved: the press is answered, nothing starts, and the next press may", async () => {
    const made = signInHost({ answers: [found("signed-out"), found("plan")] });
    const watch = made.host.watch;
    made.host.watch = () => {
      throw new Error("too many listeners");
    };
    const signIns = new ClaudeCodeSignIns();
    expect(await signIns.signIn(STAMP, made.host, page)).toEqual({ ended: "not-started" });
    expect(made.started).toEqual([]);
    expect(made.at.looks).toBe(0);
    // Nothing is left reserved: a press with a watch that works starts.
    made.host.watch = watch;
    expect(await signIns.signIn(STAMP, made.host, page)).toEqual({ ended: "found" });
    expect(made.started).toHaveLength(1);
  });

  it("F-644: a program whose end failed stays this host's: its caller is answered, and nothing else starts until its exit is seen", async () => {
    const step = deferred();
    const made = signInHost({ sleep: () => step.promise });
    const stubborn: FakeChild[] = [];
    const start = made.host.start;
    made.host.start = (request) => {
      const child = start(request) as FakeChild;
      // Its end is asked for and fails: no exit is seen.
      child.end = async () => {
        child.ends++;
        return false;
      };
      stubborn.push(child);
      return child;
    };
    const signIns = new ClaudeCodeSignIns();
    const end = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(made.children).toHaveLength(1));
    signIns.cancel(STAMP, page);
    expect(await end).toEqual({ ended: "cancelled" });
    expect(signIns.left()).toBe(1);
    // A press now starts nothing beside it.
    expect(await signIns.signIn(STAMP, made.host, page)).toEqual({ ended: "not-started" });
    expect(made.started).toHaveLength(1);
    // Its exit seen at last: the next press may start.
    stubborn[0]!.exit();
    await Promise.resolve();
    expect(signIns.left()).toBe(0);
    made.host.start = start;
    made.host.sleep = () => new Promise(() => {});
    const again = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(made.started).toHaveLength(2));
    signIns.cancel(STAMP, page);
    expect(await again).toEqual({ ended: "cancelled" });
  });

  it("F-644: a look that finds Claude Code signed in another way, or gone, ends the wait", async () => {
    for (const status of ["other", "not-found"] as const) {
      const made = signInHost({ answers: [found("signed-out"), found(status)] });
      const signIns = new ClaudeCodeSignIns();
      expect(await signIns.signIn(STAMP, made.host, page)).toEqual({ ended: "changed" });
      nothingRunning(made.children, signIns);
    }
  });

  it("F-644: quit ends a sign-in going and waits for its program; none starts after, even one whose look is out", async () => {
    const step = deferred();
    const made = signInHost({ sleep: () => step.promise });
    const signIns = new ClaudeCodeSignIns();
    const end = signIns.signIn(STAMP, made.host, page);
    await vi.waitFor(() => expect(made.children).toHaveLength(1));
    expect(signIns.left()).toBe(1);
    await signIns.stopAndWait();
    expect(await end).toEqual({ ended: "stopped" });
    nothingRunning(made.children, signIns);
    expect(await signIns.signIn(STAMP, made.host, page)).toEqual({ ended: "stopped" });
    expect(made.started).toHaveLength(1);
    // Quit while the look before the start is out: it never starts.
    const look = deferred<ClaudeCodeFound>();
    const reserved = signInHost({ look: () => look.promise });
    const other = new ClaudeCodeSignIns();
    const pressed = other.signIn(STAMP, reserved.host, page);
    const stopping = other.stopAndWait();
    look.resolve(found("signed-out"));
    await stopping;
    expect(await pressed).toEqual({ ended: "stopped" });
    expect(reserved.started).toEqual([]);
  });

  it("F-644: a start the starter refuses starts nothing, and the next press may start", async () => {
    const made = signInHost({
      answers: [found("signed-out"), found("signed-out"), found("plan")],
    });
    const refuse = made.host.start;
    made.host.start = () => {
      throw new Error("refusing a command Claude Code's sign-in doesn't start");
    };
    const signIns = new ClaudeCodeSignIns();
    expect(await signIns.signIn(STAMP, made.host, page)).toEqual({ ended: "not-started" });
    made.host.start = refuse;
    expect(await signIns.signIn(STAMP, made.host, page)).toEqual({ ended: "found" });
  });
});
