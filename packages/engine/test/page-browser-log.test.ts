// What the engine's log is told when the temporary browser a page is looked at in fails (#6955): the
// step, how the browser ended and where in its own source, and never a word of the page. The
// browser is a stand-in that ends as each check says.
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import type * as Fs from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { ScriptedAgent } from "@clawtrate/agents";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { WORKOUT_COLLECTIONS, workoutsHtml } from "../../../tools/sample-apps.ts";
import { startEngine } from "../src/index.ts";
import { previewInChrome } from "../src/tools/page-preview.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

interface StandIn {
  answer(id: number, body: object): void;
  /** Ends it by itself; its last lines come after its exit, as a pipe gives them. */
  exit(code: number | null, signal: string | null, lines?: string[]): void;
  /** A helper keeps its standard error open once it has gone. */
  held: boolean;
  stderr: PassThrough;
}
/** What a browser does with a command; true when it has dealt with it. */
type Play = (browser: StandIn, command: { id: number; method: string }) => boolean;

const stand = vi.hoisted(() => ({ plays: [] as Play[], all: [] as StandIn[] }));

/** What Chrome answers each command the preview sends. */
const ANSWERS: Record<string, object> = {
  "Target.createTarget": { targetId: "tab" },
  "Target.attachToTarget": { sessionId: "session" },
  "Runtime.evaluate": { result: { objectId: "global" } },
  "Runtime.callFunctionOn": { result: { value: { height: 100, errors: [] } } },
  "Page.captureScreenshot": { data: "iVBORw0KGgo=" },
};

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Fs>();
  const browser = /(?:Google Chrome|chrome\.exe|\/usr\/bin\/google-chrome)$/;
  return {
    ...original,
    existsSync: (path: string) => browser.test(String(path)) || original.existsSync(path),
  };
});

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcess>();
  const start = (stdio: readonly unknown[]) => {
    const play = stand.plays[stand.all.length];
    const commands = new PassThrough();
    const replies = new PassThrough();
    const stderr = new PassThrough();
    const heard = stdio[2] === "pipe";
    const child = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      signalCode: null as string | null,
      killed: false,
      stderr: heard ? stderr : null,
      stdio: [null, null, heard ? stderr : null, commands, replies],
      kill() {
        child.killed = true;
        browser.exit(null, "SIGKILL");
        return true;
      },
    });
    const browser: StandIn = {
      held: false,
      stderr,
      answer: (id, body) => void replies.write(JSON.stringify({ id, ...body }) + "\0"),
      exit(code, signal, lines = []) {
        child.exitCode = code;
        child.signalCode = signal;
        // Its close waits for its standard error, as Node's does.
        if (heard) stderr.once("close", () => child.emit("close"));
        queueMicrotask(() => {
          child.emit("exit", code, signal);
          if (!heard) child.emit("close");
          setImmediate(() => {
            if (stderr.destroyed) return;
            for (const line of lines) stderr.write(line + "\n");
            if (!browser.held) stderr.end();
          });
        });
      },
    };
    stand.all.push(browser);
    commands.on("data", (chunk: Buffer) => {
      const command = JSON.parse(chunk.toString().slice(0, -1)) as { id: number; method: string };
      if (play?.(browser, command)) return;
      browser.answer(command.id, { result: ANSWERS[command.method] ?? {} });
    });
    return child;
  };
  return {
    ...original,
    spawn: (path: string, args: string[], options: ChildProcess.SpawnOptions) =>
      args.includes("--remote-debugging-pipe")
        ? start(options.stdio as unknown[])
        : original.spawn(path, args, options),
  };
});

vi.mock("../src/tools/page-runtime.ts", () => ({
  loadPageRuntime: async () => ({
    ...{ frame: "", worker: "", react: "", preview: "", appStyle: "" },
    check: { host: "", frame: "", page: "" },
  }),
}));

beforeEach(() => {
  stand.plays = [];
  stand.all = [];
});

const PRIVATE = "private page contents";
const at =
  (method: string, then: (browser: StandIn, id: number) => void): Play =>
  (browser, command) => {
    if (command.method !== method) return false;
    then(browser, command.id);
    return true;
  };
const exits = at("Runtime.callFunctionOn", (browser) =>
  browser.exit(null, "SIGTRAP", [
    `[101:101:1228/213207.123456:INFO:CONSOLE:1] "${PRIVATE}", source: ${PRIVATE} (1)`,
    PRIVATE,
    `[101:101:1228/213207.123456:ERROR:dbus/bus.cc(408)] ${PRIVATE}`,
    `[101:107:1228/213207.123456:FATAL:base/files/scoped_file.cc:12] Check failed: ${PRIVATE}`,
    `Received signal 5 ${PRIVATE}`,
  ]),
);
const refuses = (message: string) =>
  at("Emulation.setEmulatedMedia", (browser, id) =>
    browser.answer(id, { error: { code: -32000, message } }),
  );
const throws = (className: string) =>
  at("Runtime.callFunctionOn", (browser, id) =>
    browser.answer(id, {
      result: {
        result: {},
        exceptionDetails: {
          ...{ text: PRIVATE, lineNumber: 4, columnNumber: 16 },
          exception: { className, description: `${className}: ${PRIVATE}` },
        },
      },
    }),
  );

const EXITED =
  "A page's temporary browser failed after N ms. Runtime.callFunctionOn: browser exited (SIGTRAP). Its exit: SIGTRAP. Its last errors: ERROR bus.cc:408, FATAL scoped_file.cc:12, signal 5.";
const stopped = (what: string) =>
  `A page's temporary browser failed after N ms. ${what}. Its exit: SIGKILL, after the engine stopped it. Its last errors: none.`;
/** The lines, with how long each browser ran left out. */
const told = (lines: string[]) => lines.map((line) => line.replace(/after \d+ ms/, "after N ms"));

const look = (log: (line: string) => void) =>
  previewInChrome(
    "() => ({})",
    { frame: "", worker: "", page: PRIVATE, width: 360, offset: 0, dark: true, check: "" },
    new AbortController().signal,
    log,
  );

it.each([
  ["Target.setDiscoverTargets", "startup", 30_000],
  ["Runtime.callFunctionOn", "page", 14_000],
] as const)(
  "#6955: the log and test report name the command at the time limit without starting another browser (%s)",
  async (method, phase, ms) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const waiting = Promise.withResolvers<void>();
      stand.plays = [at(method, () => waiting.resolve())];
      const lines: string[] = [];
      const result = look((line) => lines.push(line)).catch((error: unknown) => error);
      await Promise.race([waiting.promise, result]);
      await vi.advanceTimersByTimeAsync(ms);
      const why = `${method}: ${phase} time limit`;
      expect(await result).toMatchObject({
        message: "Could not capture the page in a temporary browser. Nothing was published.",
        cause: { message: why },
      });
      expect(stand.all).toHaveLength(1);
      expect(told(lines)).toEqual([stopped(why)]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("#6955: the engine's log says how each of two browsers ended, and nothing of the page", async () => {
  stand.plays = [exits, refuses("Inspected target navigated or closed")];
  const lines: string[] = [];
  await expect(look((line) => lines.push(line))).rejects.toThrow("a fresh one could not finish it");
  expect(told(lines)).toEqual([
    EXITED,
    stopped(
      "Emulation.setEmulatedMedia: command rejected (-32000, Inspected target navigated or closed)",
    ),
  ]);
});

it.each([
  [
    "a refusal the browser words itself",
    refuses(PRIVATE),
    "Emulation.setEmulatedMedia: command rejected (-32000, another reason)",
  ],
  [
    "a failure of the preview's own function",
    throws("TypeError"),
    "Runtime.callFunctionOn: preview threw (TypeError at 5:17)",
  ],
  [
    "a failure of a kind it doesn't know",
    throws("PrivateError"),
    "Runtime.callFunctionOn: preview threw (another error at 5:17)",
  ],
])(
  "#6955: a page looked at in a fresh browser leaves one line in the log for %s",
  async (_, play, what) => {
    stand.plays = [play];
    const lines: string[] = [];
    expect(await look((line) => lines.push(line))).toMatchObject({ png: "iVBORw0KGgo=" });
    expect(stand.all).toHaveLength(2);
    expect(told(lines)).toEqual([stopped(what)]);
  },
);

it("#6955: a helper that keeps a dead browser's output open doesn't hold up the fresh one, nor does a log that throws", async () => {
  stand.plays = [
    at("Runtime.callFunctionOn", (browser) => {
      browser.held = true;
      browser.exit(1, null);
    }),
  ];
  const log = vi.fn(() => {
    throw new Error("The log is closed.");
  });
  expect(await look(log)).toMatchObject({ png: "iVBORw0KGgo=" });
  expect(log).toHaveBeenCalledTimes(1);
  expect(stand.all[0]!.stderr.destroyed).toBe(true);
});

it("#6955: an app that can't be made leaves both browsers' ends in the log, tells the bot to try once more and the person only what went wrong", async () => {
  stand.plays = [exits, exits];
  const input = {
    ...{ name: "Workouts", icon: "dumbbell", tint: "green" },
    ...{ collections: WORKOUT_COLLECTIONS, html: workoutsHtml() },
  };
  const agent = new ScriptedAgent({
    turns: [[{ type: "tool", id: "make", tool: "make_app", input, tell: true }]],
  });
  const lines: string[] = [];
  const engine = await startEngine({
    home: join(tempDir("page-browser-log-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["codex", agent]]),
    env: {},
    log: (line) => lines.push(line),
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const until = async (match: (frame: Frame) => boolean): Promise<Frame> => {
    for (;;) {
      const frame = await peer.next();
      if (match(frame)) return frame;
    }
  };
  const made = async (to: Peer, id: string, kind: string, payload: Frame) => {
    to.send({ t: "command", id, kind, payload });
    const result = await until((frame) => frame.t === "result" && frame.id === id);
    return (result.made as string[])[0]!;
  };
  const bot = { name: "Ada", job: "Draws.", agent: "codex", permissions: "full" };
  const botId = await made(peer, "bot", "bot.create", bot);
  const taskId = await made(peer, "task", "task.create", { botId, title: "Exercises" });
  peer.send({
    ...{ t: "command", id: "send", kind: "message.send" },
    payload: { taskId, text: "Make a workout tracker" },
  });
  const browsers = () => lines.filter((line) => line.startsWith("A page's temporary browser"));
  await vi.waitFor(() => expect(browsers()).toHaveLength(2), { timeout: 10_000 });
  expect(told(browsers())).toEqual([EXITED, EXITED]);

  const shown = await vi.waitFor(async () => {
    peer.send({ t: "follow", stream: "task", taskId });
    const task = await until((frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    expect(task.turns).toMatchObject([{ status: "finished" }]);
    return task;
  });
  const why =
    "The temporary browser crashed twice while capturing the page. Nothing was published.";
  // The scripted bot repeats what the tool answered it.
  const messages = shown.messages as Frame[];
  expect(messages.at(-1)).toMatchObject({
    text: `${why} There is no app yet. Try once more. If it fails again, tell the person that the app couldn't be made.`,
  });
  // The row under "Couldn't make an app" is drawn from the call as recorded.
  expect(shown.items).toMatchObject([{ id: "make", status: "failed", detail: why }]);
  expect(messages.filter((message) => message.file)).toEqual([]);
});
