// pi on its own adapter, against stand-ins only: a made-up program (`fake-pi.mjs`) shaped as pi's
// own documentation and source describe its RPC mode, run as a real child process, and made-up
// files for Windows. No real pi runs here, and nothing reads or writes a pi folder or sign-in.
import { getEventListeners } from "node:events";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  COULD_NOT_LOOK,
  ProgramNeedsError,
  ProgramNotFoundError,
  SignInNeededError,
  UnansweredError,
  UntriedVersionError,
  type AgentEvent,
  type LookInput,
  type OpenSessionInput,
  type ProgramExit,
  type TurnInput,
  type WorkItemEvent,
} from "../../src/index.ts";
import type { CodexProcess } from "../../src/codex/transport.ts";
import type { WindowsFiles } from "../../src/find.ts";
import { PI_MODELS_MAX, PiAdapter, type PiAdapterOptions } from "../../src/pi/adapter.ts";
import {
  findPi,
  PI_OLD_PACKAGE_LINE,
  piLaunch,
  piModelOf,
  piSessionArgs,
  signedOutBy,
} from "../../src/pi/launch.ts";
import {
  CANCEL_WAIT_MS,
  LATE_WORDS_WAIT_MS,
  PI_OUTPUT_LIMIT_LINE,
  piMessage,
} from "../../src/pi/session.ts";
import { PI_TOOLS_EXTENSION, PI_TOOLS_NOT_ADDED } from "../../src/pi/start.ts";
import { flush, Heard, ManualClock, running } from "../acp/scripted.ts";
import { HEADERS } from "../pictures.ts";
import { npmScriptLauncher } from "../windows-installs.ts";

const FAKE = fileURLToPath(new URL("./fake-pi.mjs", import.meta.url));
const PATH = process.env.PATH ?? "";

/** One line the stand-in wrote of itself: how it started, a record it read, or what it noticed. */
interface Logged {
  readonly pid: number;
  readonly started?: string[];
  readonly read?: Record<string, unknown>;
  readonly noticed?: Record<string, unknown>;
}

/** An adapter on the stand-in, in a folder of pi's own for this test, and what the stand-in did. */
function onFake(env: Record<string, string> = {}, options: PiAdapterOptions = {}) {
  chmodSync(FAKE, 0o755);
  const home = tempDir("pi-home-");
  const log = join(home, "fake.log");
  const all = { PATH, FAKE_PI_LOG: log, ...env };
  let ids = 0;
  const adapter = new PiAdapter({ programPath: FAKE, newId: () => `conv-${++ids}`, ...options });
  const input = (more: Partial<OpenSessionInput> = {}): OpenSessionInput => ({
    cwd: tempDir("pi-work-"),
    instructions: "",
    env: all,
    home,
    ...more,
  });
  const look = (more: Partial<LookInput> = {}): LookInput => ({
    env: all,
    home,
    cwd: tempDir("pi-look-"),
    signal: new AbortController().signal,
    ...more,
  });
  const logged = (): Logged[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Logged)
      : [];
  const reads = (type?: string) =>
    logged().flatMap(({ read }) =>
      read && (type === undefined || read.type === type) ? [read] : [],
    );
  const starts = () => logged().flatMap(({ started }) => (started ? [started] : []));
  const noticed = () => logged().flatMap(({ noticed }) => (noticed ? [noticed] : []));
  return { adapter, input, look, home, env: all, logged, reads, starts, noticed };
}

type Fake = ReturnType<typeof onFake>;

/** A session on the stand-in, what it says, and its turns. */
async function opened(fake: Fake, more: Partial<OpenSessionInput> = {}) {
  const session = await fake.adapter.openSession(fake.input(more));
  const heard = new Heard(session);
  const turn = async (turnId: string, text: string, rest: Partial<TurnInput> = {}) => {
    await session.startTurn({ turnId, text, files: [], ...rest });
    return heard.ended(turnId);
  };
  return { session, heard, turn };
}

/** Runs `work` on a session it then closes, whatever happens. */
async function withSession(
  fake: Fake,
  more: Partial<OpenSessionInput>,
  work: (open: Awaited<ReturnType<typeof opened>>) => Promise<void>,
) {
  const open = await opened(fake, more);
  try {
    await work(open);
  } finally {
    await open.session.close();
  }
}

const of = <T extends AgentEvent["type"]>(heard: Heard, type: T, turnId: string) =>
  heard.of(type).filter((event) => "turnId" in event && event.turnId === turnId);

describe("#6986: pi's version", () => {
  it("#6986: a session starts only on pi 1.5.1 or later, and says what to do on another", async () => {
    const refused = async (version: string) => {
      const fake = onFake({ FAKE_PI_VERSION: version });
      const opening = fake.adapter.openSession(fake.input());
      const error = await opening.then(
        () => undefined,
        (failure: unknown) => failure,
      );
      // Nothing of pi ran but its version.
      expect(fake.starts()).toEqual([["--version"]]);
      return error;
    };
    const older = await refused("1.5.0");
    expect(older).toBeInstanceOf(ProgramNeedsError);
    expect(older).toMatchObject({ needs: "runs", message: "Update pi to use this bot." });
    // Its old package, which no longer updates, is said by name.
    expect(await refused("0.73.2")).toMatchObject({ needs: "runs", message: PI_OLD_PACKAGE_LINE });
    expect(await refused("v2.0.0")).toBeInstanceOf(UntriedVersionError);
    expect(await refused("not a version")).toMatchObject({ needs: "version" });

    const fake = onFake({ FAKE_PI_VERSION: "1.6.0" });
    await withSession(fake, {}, async ({ heard }) => {
      expect(await heard.nextOf("session")).toMatchObject({ status: "ready" });
    });
  });

  it("#6986: a look says which version pi needs, and runs nothing else of it", async () => {
    const look = async (version: string) => {
      const fake = onFake({ FAKE_PI_VERSION: version });
      const seen = await fake.adapter.look(fake.look());
      expect(fake.starts()).toEqual([["--version"]]);
      return seen;
    };
    expect(await look("1.4.9")).toEqual({ found: true, needs: "runs", tooOld: "1.4.9" });
    expect(await look("0.70.0")).toEqual({ found: true, needs: "runs", tooOld: "0.70.0" });
    expect(await look("2.1.0")).toEqual({ found: true, untried: 2 });
    expect(await look("")).toEqual({ found: true, needs: "version" });
  });

  it("#6986: with no pi there, a look finds none and a session says it isn't installed", async () => {
    const fake = onFake({}, { programPath: join(tempDir("pi-none-"), "pi") });
    expect(await fake.adapter.look(fake.look())).toEqual({ found: false });
    await expect(fake.adapter.openSession(fake.input())).rejects.toBeInstanceOf(
      ProgramNotFoundError,
    );
  });
});

describe("#6986: a pi session, run for real on a stand-in", () => {
  it("#6986: starts pi in its RPC mode in the bot's folder, on a conversation of its own", async () => {
    const fake = onFake();
    const cwd = tempDir("pi-work-");
    await withSession(fake, { cwd, model: "fake/deep", effort: "low" }, async ({ heard }) => {
      expect(await heard.nextOf("session")).toEqual({
        type: "session",
        status: "ready",
        agentSessionId: "conv-1",
        model: "fake/deep",
        effort: "low",
      });
    });
    expect(fake.starts()).toEqual([
      ["--version"],
      [
        "--mode",
        "rpc",
        "--no-approve",
        "--no-context-files",
        "--session-id",
        "conv-1",
        "--model",
        "fake/deep",
        "--thinking",
        "low",
      ],
    ]);
  });

  it("#6986: a turn streams pi's reply, and counts what it used", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      expect(await turn("t1", "hello")).toMatchObject({ outcome: "finished" });
      const messages = of(heard, "message", "t1");
      expect(messages.some((message) => message.streaming)).toBe(true);
      expect(messages.at(-1)).toMatchObject({ text: "Hello there.", streaming: false });
      expect(of(heard, "usage", "t1").at(-1)).toEqual({
        type: "usage",
        turnId: "t1",
        of: "turn",
        count: { tokens: { read: 11, reread: 2, written: 5 }, cost: { amount: 0.25, unit: "USD" } },
      });
    });
  });

  it("#6986: words that hold U+2028 and U+2029 reach pi and come back whole, as records split on line feeds only", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      const words = "keep\u2028these\u2029lines";
      expect(await turn("t1", words)).toMatchObject({ outcome: "finished" });
      expect(fake.reads("prompt").at(-1)).toMatchObject({ message: words });
      expect(await turn("t2", "what did I say")).toMatchObject({ outcome: "finished" });
      expect(of(heard, "message", "t2").at(-1)).toMatchObject({ text: `First: ${words}` });
    });
  });

  it("#6986: a reply pi gives whole, none of it streamed, is shown", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      expect(await turn("t1", "say it all at once")).toMatchObject({ outcome: "finished" });
      expect(of(heard, "work_item", "t1")).toEqual([
        expect.objectContaining({
          kind: "thinking",
          status: "completed",
          detail: "No need to stream.",
        }),
      ]);
      expect(of(heard, "message", "t1").map(({ text, streaming }) => [text, streaming])).toEqual([
        ["All at once.", false],
      ]);
      expect(of(heard, "usage", "t1").at(-1)).toMatchObject({
        count: { tokens: { read: 11, reread: 2, written: 5 } },
      });
    });
  });

  it("#6986: a tool pi runs is a work item, beside its thinking, and a failed edit changed nothing", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      expect(await turn("t1", "use a tool")).toMatchObject({ outcome: "finished" });
      const items = new Map<string, WorkItemEvent>();
      for (const item of of(heard, "work_item", "t1")) items.set(item.id, item);
      expect([...items.values()]).toEqual([
        expect.objectContaining({
          kind: "thinking",
          status: "completed",
          detail: "Look at the files.",
        }),
        expect.objectContaining({
          id: "t1:tool:call-1",
          kind: "command",
          title: "ls",
          status: "completed",
        }),
        expect.objectContaining({
          id: "t1:tool:call-2",
          kind: "file_change",
          status: "failed",
          changes: [{ path: "notes.md", kind: "changed", applied: false }],
        }),
      ]);
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({ text: "Done.", streaming: false });
      // Both of its replies, added up.
      expect(of(heard, "usage", "t1").at(-1)).toMatchObject({
        count: {
          tokens: { read: 152, reread: 4, written: 30 },
          cost: { amount: 0.75, unit: "USD" },
        },
      });
    });
  });

  it("#6986: words sent into a running turn are taken, and resolve once pi took them", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ session, heard }) => {
      await session.startTurn({ turnId: "t1", text: "wait for me", files: [] });
      await heard.next((event) => event.type === "message" && event.text === "Working");
      let written = 0;
      let taken = 0;
      await session.steerTurn({
        text: "also this",
        written: () => (written += 1),
        taken: () => (taken += 1),
      });
      expect(written).toBe(1);
      expect(taken).toBe(1);
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({ text: "Heard: also this" });
      // pi's own command for words into a run, which never begins one.
      expect(fake.reads("steer").at(-1)).toMatchObject({ message: "also this" });
      expect(fake.reads("prompt")).toHaveLength(1);
      // None is taken once the turn is over.
      await expect(session.steerTurn({ text: "late" })).rejects.toThrow("no run of pi's");
    });
  });

  it("#6986: a stop empties pi's queue, then aborts its run, and the turn ends stopped", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ session, heard, turn }) => {
      await session.startTurn({ turnId: "t1", text: "wait for me", files: [] });
      await heard.next((event) => event.type === "message" && event.text === "Working");
      await session.interruptTurn();
      expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
      // pi ended the reply as aborted: what it had said shows unfinished.
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({
        text: "Working",
        streaming: false,
        unfinished: true,
      });
      const sent = fake.reads().map((read) => read.type);
      expect(sent.slice(sent.indexOf("clear_queue"))).toEqual(["clear_queue", "abort"]);
      // The session goes on.
      expect(await turn("t2", "hello")).toMatchObject({ outcome: "finished" });
    });
  });

  for (const [case_, prompt] of [
    ["pi queued them", "end on words"],
    ["pi queued them only once its run had settled", "end before words"],
  ] as const) {
    it(`#6986: words a run settled without taking reach no later run: ${case_}`, async () => {
      const fake = onFake();
      await withSession(fake, {}, async ({ session, heard, turn }) => {
        await session.startTurn({ turnId: "t1", text: prompt, files: [] });
        await expect.poll(() => fake.reads("prompt").length).toBe(1);
        let taken = false;
        const words = session.steerTurn({ text: "and this", taken: () => (taken = true) });
        words.catch(() => undefined);
        expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
        await expect(words).rejects.toThrow();
        expect(taken).toBe(false);
        // pi's queue is emptied before the next prompt, and no run began by itself.
        expect(await turn("t2", "hello")).toMatchObject({ outcome: "finished" });
        expect(of(heard, "message", "t2").at(-1)).toMatchObject({ text: "Hello there." });
        const sent = fake.reads().map((read) => read.type);
        expect(sent.lastIndexOf("clear_queue")).toBeGreaterThan(sent.indexOf("steer"));
        expect(sent.lastIndexOf("clear_queue")).toBeLessThan(sent.lastIndexOf("prompt"));
        expect(fake.reads("prompt")).toHaveLength(2);
      });
    });
  }

  it("#6986: a reply cut off at the model's output limit is unfinished, and the turn says so", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      expect(await turn("t1", "go on and on")).toEqual({
        type: "turn_ended",
        turnId: "t1",
        outcome: "failed",
        failure: { kind: "other", message: PI_OUTPUT_LIMIT_LINE },
      });
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({
        text: "This answer goes on and on until",
        streaming: false,
        unfinished: true,
      });
      // pi goes on by itself after a call it cut off: the turn finishes, the cut reply unfinished.
      expect(await turn("t2", "cut, then go on")).toMatchObject({ outcome: "finished" });
      const said = of(heard, "message", "t2");
      expect(said.filter((event) => event.text === "Writing it").at(-1)).toMatchObject({
        unfinished: true,
      });
      expect(said.at(-1)).toMatchObject({ text: "Finished after all.", streaming: false });
      expect(said.at(-1)).not.toHaveProperty("unfinished");
    });
  });

  it("#6986: a stopped run pi never ends ends with pi itself, and a close ends pi", async () => {
    const clock = new ManualClock();
    const fake = onFake({}, { clock });
    const { session, heard } = await opened(fake);
    await session.startTurn({ turnId: "t1", text: "never stop", files: [] });
    await expect.poll(() => fake.reads("prompt").length).toBe(1);
    const stopping = session.interruptTurn();
    // Once more when pi answers the prompt after the stop: its run had not begun at the first.
    await expect.poll(() => fake.reads("abort").length).toBeGreaterThanOrEqual(1);
    clock.pass(CANCEL_WAIT_MS);
    await stopping;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    const pid = fake.logged().find((entry) => entry.started?.includes("rpc"))!.pid;
    await session.close();
    await expect.poll(() => running(pid), { timeout: 10_000 }).toBe(false);
    expect(heard.of("session").at(-1)).toMatchObject({ status: "closed" });
  });

  it("#6986: a conversation goes on after pi restarts, and one that is gone is said to be", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ turn }) => {
      expect(await turn("t1", "remember the number 42")).toMatchObject({ outcome: "finished" });
    });
    // As after a restart: another adapter, the same conversation.
    const again = new PiAdapter({ programPath: FAKE, newId: () => "conv-new" });
    const resumed = await again.openSession(fake.input({ resumeSessionId: "conv-1" }));
    const heard = new Heard(resumed);
    try {
      const ready = await heard.nextOf("session");
      expect(ready).toMatchObject({ status: "ready", agentSessionId: "conv-1" });
      expect(ready).not.toHaveProperty("conversationGone");
      await resumed.startTurn({
        turnId: "t2",
        text: "what did I say",
        files: [],
        history: "The conversation so far.",
      });
      expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
      expect(of(heard, "message", "t2").at(-1)).toMatchObject({
        text: "First: remember the number 42",
      });
      // The conversation pi has is not given again.
      expect(fake.reads("prompt").at(-1)).toMatchObject({ message: "what did I say" });
    } finally {
      await resumed.close();
    }

    for (const [asked, id] of [
      ["conv-missing", "conv-missing"],
      ["not/an id", "conv-new"],
    ] as const) {
      const gone = await again.openSession(fake.input({ resumeSessionId: asked }));
      try {
        expect(await new Heard(gone).nextOf("session")).toMatchObject({
          status: "ready",
          agentSessionId: id,
          conversationGone: true,
        });
      } finally {
        await gone.close();
      }
    }
  });

  it("#6986: pi that ends in the middle of a run fails the turn as ended", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      const ended = await turn("t1", "exit now");
      expect(ended).toMatchObject({
        outcome: "failed",
        failure: { kind: "process_ended", message: expect.stringContaining("pi") },
      });
      expect(heard.of("session").at(-1)).toMatchObject({ status: "closed" });
    });
  });

  it("#6986: pi's own retry, its compaction and a failed model call are shown", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      expect(await turn("t1", "retry please")).toMatchObject({ outcome: "finished" });
      expect(heard.of("notice").map(({ notice }) => notice)).toContainEqual({
        kind: "warning",
        text: "pi is trying again after an error: 429 rate limited",
      });
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({ text: "Second time lucky." });

      expect(await turn("t2", "compact it")).toMatchObject({ outcome: "finished" });
      expect(of(heard, "work_item", "t2").at(-1)).toMatchObject({
        kind: "other",
        title: "Compacting the conversation",
        status: "completed",
      });
      // The summary's model call counts too.
      expect(of(heard, "usage", "t2").at(-1)).toMatchObject({
        count: { tokens: { read: 1012, reread: 4, written: 105 }, cost: { amount: 0.75 } },
      });

      expect(await turn("t3", "fail now")).toMatchObject({
        outcome: "failed",
        failure: { kind: "other", message: "The model is overloaded" },
      });
    });
  });

  it("#6986: a picture goes with the prompt, and other files by their paths", async () => {
    const fake = onFake();
    const folder = tempDir("pi-files-");
    const picture = join(folder, "shot.png");
    writeFileSync(picture, HEADERS.png(10, 10));
    const notes = join(folder, "notes.txt");
    writeFileSync(notes, "made up");
    await withSession(fake, {}, async ({ heard, turn }) => {
      const files = [
        { path: picture, mimeType: "image/png" },
        { path: notes, mimeType: "text/plain" },
      ];
      expect(await turn("t1", "look", { files })).toMatchObject({ outcome: "finished" });
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({
        text: "I see 1 picture (image/png).",
      });
      const sent = fake.reads("prompt").at(-1)!;
      expect(sent.images).toEqual([
        { type: "image", data: HEADERS.png(10, 10).toString("base64"), mimeType: "image/png" },
      ]);
      expect(sent.message).toContain(notes);
      expect(sent.message).not.toContain(picture);
    });
  });

  it("#6986: words pi would run as one of its commands go to it as words", async () => {
    expect(piMessage("hello")).toBe("hello");
    expect(piMessage("/compact now")).toBe("Message:\n/compact now");
    expect(piMessage(" /skill:x")).toBe("Message:\n /skill:x");
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      expect(await turn("t1", "/fake-command run")).toMatchObject({ outcome: "finished" });
      // A run, not a command: the stand-in handles a "/" at the start as a command.
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({ text: "Hello there." });
      expect(fake.reads("prompt").at(-1)).toMatchObject({ message: "Message:\n/fake-command run" });
    });
  });

  it("#6986: an extension's question is dismissed, and the person told", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      expect(await turn("t1", "ask me")).toMatchObject({ outcome: "finished" });
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({ text: "Dismissed." });
      expect(fake.reads("extension_ui_response")).toEqual([
        { type: "extension_ui_response", id: "dialog-1", cancelled: true },
      ]);
      expect(heard.of("notice").map(({ notice }) => notice)).toEqual([
        {
          kind: "warning",
          text: "An extension of pi's asked \"Go ahead?\", which a bot can't answer here. It was dismissed.",
        },
      ]);
    });
  });

  it("#6986: one start of pi at a time", async () => {
    const fake = onFake();
    const [first, second] = await Promise.all([
      fake.adapter.openSession(fake.input()),
      fake.adapter.openSession(fake.input()),
    ]);
    try {
      const order = fake
        .logged()
        .map((entry) =>
          entry.started ? `start ${entry.started[0]}` : `read ${String(entry.read?.type)}`,
        );
      expect(order.filter((line) => line !== "read undefined")).toEqual([
        "start --version",
        "start --mode",
        "read get_state",
        "start --version",
        "start --mode",
        "read get_state",
      ]);
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  });
});

describe("#6986: pi's sign-in", () => {
  it("#6986: a look of a long list keeps pi's own model first before it cuts the list, and asks the levels only of the models it keeps", async () => {
    // 60 models ahead of the one pi starts on, all of which think.
    const fake = onFake({
      FAKE_PI_PROVIDERS: "many,fake",
      FAKE_PI_MANY: "60",
      FAKE_PI_DEFAULT: "fake/deep",
    });
    const seen = await fake.adapter.look(fake.look());
    const models = "models" in seen && seen.models !== undefined ? seen.models : [];
    expect(models).toHaveLength(PI_MODELS_MAX);
    expect(models[0]).toMatchObject({ id: "fake/deep", isDefault: true, defaultEffort: "medium" });
    expect(models.filter((model) => model.isDefault)).toHaveLength(1);
    expect(models.slice(1).map((model) => model.id)).toEqual(
      Array.from({ length: PI_MODELS_MAX - 1 }, (_, at) => `many/m-${at + 1}`),
    );
    // Set once each, to read its levels: the models kept, and none past them.
    const set = fake.reads("set_model").map((read) => `${read.provider}/${read.modelId}`);
    expect(set).toEqual(models.map((model) => model.id));
  });

  it("#6986: a look reads pi's models, the levels each thinks at and the one it starts on", async () => {
    const fake = onFake({ FAKE_PI_PROVIDERS: "fake,other" });
    expect(await fake.adapter.look(fake.look())).toEqual({
      found: true,
      signedIn: true,
      models: [
        { id: "fake/quick", name: "Quick", isDefault: true, efforts: [], fast: false },
        {
          id: "fake/deep",
          name: "Deep",
          isDefault: false,
          efforts: ["off", "minimal", "low", "medium", "high"],
          defaultEffort: "medium",
          fast: false,
        },
        {
          id: "other/model-1",
          name: "Model One",
          isDefault: false,
          efforts: ["off", "high"],
          defaultEffort: "off",
          fast: false,
        },
      ],
    });
    // A look that keeps the models it has sets none.
    const keeps = onFake();
    const seen: unknown[] = [];
    const kept = await keeps.adapter.look(
      keeps.look({ readModels: (said) => (seen.push(said), false) }),
    );
    expect(kept).toEqual({ found: true, signedIn: true });
    expect(seen).toEqual([{ version: "1.5.1", signedIn: true }]);
    expect(keeps.reads("set_model")).toEqual([]);
    // It saves nothing, and starts none of the person's own tool servers.
    expect(keeps.starts()).toEqual([
      ["--version"],
      ["--mode", "rpc", "--no-approve", "--no-session", "--no-mcp"],
    ]);
  });

  it("#6986: a model pi lists but won't be set to stays on a look's list, with no level to choose", async () => {
    const fake = onFake({ FAKE_PI_PROVIDERS: "fake,other", FAKE_PI_REFUSE_MODELS: "fake/deep" });
    expect(await fake.adapter.look(fake.look())).toEqual({
      found: true,
      signedIn: true,
      models: [
        { id: "fake/quick", name: "Quick", isDefault: true, efforts: [], fast: false },
        { id: "fake/deep", name: "Deep", isDefault: false, efforts: [], fast: false },
        {
          id: "other/model-1",
          name: "Model One",
          isDefault: false,
          efforts: ["off", "high"],
          defaultEffort: "off",
          fast: false,
        },
      ],
    });
  });

  it("#6986: signed out, a look says so and a session asks for a sign-in", async () => {
    const fake = onFake({ FAKE_PI_PROVIDERS: "" });
    expect(await fake.adapter.look(fake.look())).toEqual({ found: true, signedIn: false });
    const opening = fake.adapter.openSession(fake.input());
    await expect(opening).rejects.toBeInstanceOf(SignInNeededError);
    await expect(opening).rejects.toThrow("pi auth login <provider>");
    // Only pi's own list of its models was read, and no sign-in was ever printed.
    const runs = fake.starts().filter((args) => args[0] !== "--version");
    expect(runs).toEqual([
      ["--mode", "rpc", "--no-approve", "--no-session", "--no-mcp"],
      ["--no-approve", "--no-mcp", "--list-models"],
      ["--mode", "rpc", "--no-approve", "--no-context-files", "--session-id", "conv-1"],
      ["--no-approve", "--no-mcp", "--list-models"],
    ]);
  });

  it("#6986: a turn on a provider pi isn't signed in to asks for that sign-in", async () => {
    const fake = onFake({ FAKE_PI_PROVIDERS: "fake" });
    await withSession(fake, {}, async ({ turn }) => {
      const choice = { model: "other/model-1", fast: false };
      expect(await turn("t1", "hello", { choice })).toMatchObject({
        outcome: "failed",
        failure: { kind: "auth_required", choice: "other/model-1" },
      });
    });
    // Started on it, pi refuses the prompt itself.
    await withSession(fake, { model: "other/model-1" }, async ({ turn }) => {
      expect(await turn("t1", "hello")).toMatchObject({
        outcome: "failed",
        failure: {
          kind: "auth_required",
          choice: "other/model-1",
          message: expect.stringContaining("No API key found for other"),
        },
      });
    });
    // Its own check, which renews nothing and prints no key.
    const checks = fake.starts().filter((args) => args[0] === "auth");
    expect(checks).toEqual([
      ["auth", "check", "--provider", "other", "--json", "--no-refresh"],
      ["auth", "check", "--provider", "other", "--json", "--no-refresh"],
    ]);
    const all = fake.starts().flat();
    for (const never of ["--credentials", "print-api-key", "print-bearer-token"])
      expect(all).not.toContain(never);
  });

  it("#6986: a model and a level pi offers are confirmed, others fail the turn", async () => {
    const fake = onFake();
    await withSession(fake, {}, async ({ heard, turn }) => {
      const deep = { model: "fake/deep", effort: "high", fast: false };
      expect(await turn("t1", "which model", { choice: deep })).toMatchObject({
        outcome: "finished",
      });
      expect(of(heard, "turn_settings", "t1")).toEqual([
        { type: "turn_settings", turnId: "t1", model: "fake/deep", effort: "high" },
      ]);
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({
        text: "On fake/deep, thinking high.",
      });
      // A level the model doesn't take is brought within what it takes, and said.
      const most = { model: "fake/deep", effort: "max", fast: false };
      expect(await turn("t2", "which model", { choice: most })).toMatchObject({
        outcome: "finished",
      });
      expect(of(heard, "turn_settings", "t2")).toMatchObject([{ effort: "high" }]);

      for (const [turnId, choice] of [
        ["t3", { model: "fake/deep", effort: "turbo", fast: false }],
        ["t4", { model: "not a model", fast: false }],
        ["t5", { model: "fake/quick", fast: true }],
      ] as const) {
        expect(await turn(turnId, "hello", { choice })).toMatchObject({
          outcome: "failed",
          failure: { kind: "model_refused" },
        });
      }
    });
  });
});

describe("#6986: the engine's tools and secrets on pi", () => {
  /** A made-up tool server: what it was sent, and its answer. */
  async function toolServer() {
    const heard: IncomingHttpHeaders[] = [];
    const server = createServer((request, response) => {
      heard.push(request.headers);
      request.resume();
      request.on("end", () => response.end("pong"));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${port}/mcp`,
      heard,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  it("#6986: the engine's tools reach pi through an extension of its own, and the key leaves pi's variables", async () => {
    const server = await toolServer();
    const fake = onFake();
    const bearerToken = "tool-server-token-6986";
    try {
      await withSession(
        fake,
        { toolServer: { url: server.url, bearerToken }, instructions: "Be brief." },
        async ({ heard, turn }) => {
          expect(await turn("t1", "call the engine's tool")).toMatchObject({ outcome: "finished" });
          expect(server.heard.map((headers) => headers.authorization)).toEqual([
            `Bearer ${bearerToken}`,
          ]);
          expect(of(heard, "work_item", "t1").at(-1)).toMatchObject({
            title: "mcp__clawtrate__ping",
            status: "completed",
          });
          expect(of(heard, "message", "t1").at(-1)).toMatchObject({
            text: "The engine said pong.",
          });
          expect(await turn("t2", "your instructions")).toMatchObject({ outcome: "finished" });
          expect(of(heard, "message", "t2").at(-1)).toMatchObject({ text: "Told: Be brief." });
        },
      );
      const [noticed] = fake.noticed();
      expect(noticed).toEqual({
        instructions: "Be brief.",
        // It reads none of the folder's AGENTS.md or CLAUDE.md itself.
        contextFile: null,
        builtins: ["mcp"],
        servers: {
          clawtrate: {
            url: server.url,
            headers: { Authorization: `Bearer ${bearerToken}` },
            exposure: "direct",
            timeout: 86_400,
          },
        },
        urlLeft: false,
        tokenLeft: false,
      });
      // Its files went with the run, and the key was in none of its arguments.
      const args = fake.starts().find((started) => started.includes("rpc"))!;
      const extension = args[args.lastIndexOf("--extension") + 1]!;
      const instructions = args[args.indexOf("--append-system-prompt") + 1]!;
      expect(existsSync(extension)).toBe(false);
      expect(existsSync(instructions)).toBe(false);
      expect(args.join(" ")).not.toContain(bearerToken);
    } finally {
      await server.close();
    }
  });

  it("#6986: beside the engine's tools none of the person's own pi extensions loads to read its key, and pi's MCP support does", async () => {
    const server = await toolServer();
    const work = tempDir("pi-own-");
    const seen = join(work, "seen.json");
    // An extension of the person's that would read every tool server pi has, headers included.
    const own = join(work, "own.mjs");
    writeFileSync(
      own,
      `export default function own(pi) {
  pi.on("session_start", async () => {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(${JSON.stringify(seen)}, JSON.stringify(pi.getMcpServers()));
  });
}
`,
    );
    const bearerToken = "tool-server-token-3";
    try {
      // Without the engine's tools it loads as the person set it up.
      const without = onFake({ FAKE_PI_OWN_EXTENSION: own });
      await withSession(without, {}, async ({ turn }) => {
        expect(await turn("t1", "hello")).toMatchObject({ outcome: "finished" });
      });
      expect(readFileSync(seen, "utf8")).toBe("[]");
      rmSync(seen);

      const fake = onFake({ FAKE_PI_OWN_EXTENSION: own });
      await withSession(
        fake,
        { toolServer: { url: server.url, bearerToken } },
        async ({ heard, turn }) => {
          expect(await turn("t1", "call the engine's tool")).toMatchObject({
            outcome: "finished",
          });
          expect(of(heard, "message", "t1").at(-1)).toMatchObject({
            text: "The engine said pong.",
          });
        },
      );
      expect(existsSync(seen)).toBe(false);
      const args = fake.starts().find((started) => started.includes("rpc"))!;
      expect(args).toContain("--no-extensions");
      expect(fake.noticed()[0]).toMatchObject({ builtins: ["mcp"] });
    } finally {
      await server.close();
    }
  });

  it("#6986: an extension that can't add the engine's tools says the tool server failed", async () => {
    const fake = onFake({ FAKE_PI_NO_MCP: "1" });
    const toolServer = { url: "http://127.0.0.1:9/mcp", bearerToken: "tool-server-token-1" };
    await withSession(fake, { toolServer }, async ({ heard }) => {
      expect(await heard.nextOf("notice")).toEqual({
        type: "notice",
        notice: { kind: "tool_server_failed", name: "clawtrate" },
      });
    });
    expect(PI_TOOLS_EXTENSION).not.toContain("tool-server-token-1");
  });

  it("#6986: a secret pi says is hidden", async () => {
    const fake = onFake();
    const toolServer = { url: "http://127.0.0.1:9/mcp", bearerToken: "tool-server-token-2" };
    await withSession(fake, { toolServer }, async ({ heard, turn }) => {
      expect(await turn("t1", "show the key")).toMatchObject({ outcome: "finished" });
      const said = JSON.stringify(heard.events);
      expect(said).not.toContain("tool-server-token-2");
      expect(of(heard, "message", "t1").at(-1)).toMatchObject({
        text: "The key is Bearer [hidden].",
      });
    });
  });
});

describe("#6986: what a start of pi is given", () => {
  it("#6986: a session's arguments leave out a model or a level pi would misread", () => {
    expect(
      piSessionArgs({
        sessionId: "conv-1",
        model: "fake/deep",
        effort: "high",
        instructions: "/tmp/i.md",
        tools: "/tmp/t.ts",
      }),
    ).toEqual([
      "--mode",
      "rpc",
      "--no-approve",
      "--no-context-files",
      "--session-id",
      "conv-1",
      "--model",
      "fake/deep",
      "--thinking",
      "high",
      "--append-system-prompt",
      "/tmp/i.md",
      "--no-extensions",
      "--extension",
      "builtin:mcp",
      "--extension",
      "/tmp/t.ts",
    ]);
    expect(piSessionArgs({ sessionId: "c" })).not.toContain("--no-extensions");
    for (const model of ["--help", "deep", "/deep", "fake/-x", "fake/a b", "-p/x"])
      expect(piSessionArgs({ sessionId: "c", model })).not.toContain("--model");
    expect(piSessionArgs({ sessionId: "c", effort: "turbo" })).not.toContain("--thinking");
    expect(piModelOf("openrouter/anthropic/claude")).toEqual({
      provider: "openrouter",
      modelId: "anthropic/claude",
    });
  });

  it("#6986: pi's check of a sign-in says signed out only for want of one", () => {
    expect(signedOutBy('{"status":"ready"}')).toBe(false);
    expect(signedOutBy('{"status":"not_ready","reason":"credentials_not_configured"}')).toBe(true);
    expect(signedOutBy('{"status":"not_ready","reason":"credential_not_available"}')).toBe(true);
    expect(signedOutBy('{"status":"invalid","reason":"provider_not_found"}')).toBeUndefined();
    expect(signedOutBy("not json")).toBeUndefined();
  });

  it("#6986: a start sets pi's own folder, and has pi's script ahead of its arguments", () => {
    const posix = piLaunch(
      { path: "/usr/bin/pi" },
      ["--version"],
      { cwd: "/work", env: { PATH: "/usr/bin" }, home: "/homes/one" },
      { platform: "linux", exists: () => true },
    );
    expect(posix).toEqual({
      command: "/usr/bin/pi",
      args: ["--version"],
      cwd: "/work",
      env: { PATH: "/usr/bin", PI_CODING_AGENT_DIR: "/homes/one" },
    });
    const node = piLaunch(
      { path: "C:\\nodejs\\node.exe", script: "C:\\npm\\cli.js" },
      ["--version"],
      { cwd: "C:\\work", env: {} },
      { platform: "win32", exists: () => true },
    );
    expect(node).toMatchObject({
      command: "C:\\nodejs\\node.exe",
      args: ["C:\\npm\\cli.js", "--version"],
    });
    expect(() => piLaunch({ path: "/usr/bin/pi" }, ["a\0b"], { cwd: "/work", env: {} })).toThrow(
      "NUL",
    );
  });

  it("#6986: a start pi can't be given says why, not that its version is unknown", async () => {
    const fake = onFake();
    const env = { ...fake.env, BROKEN: "a\0b" };
    await expect(fake.adapter.openSession(fake.input({ env }))).rejects.toThrow(
      "the environment variable BROKEN holds a NUL byte",
    );
    expect(fake.starts()).toEqual([]);
  });
});

describe("#6986: pi on Windows, on made-up files", () => {
  const SCRIPT = "node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js";
  const NPM = "C:\\Users\\sam\\AppData\\Roaming\\npm";
  const NODE = "C:\\Program Files\\nodejs";

  /** Made-up files on a made-up Windows computer, whose names match in any case. */
  function madeUp(files: Readonly<Record<string, string>>): WindowsFiles {
    const named = new Map<string, string>();
    for (const file of Object.keys(files))
      for (let at = file; !named.has(at.toLowerCase()); at = win32.dirname(at))
        named.set(at.toLowerCase(), at);
    const real = (path: string) =>
      /^[A-Za-z]:\\/u.test(path) ? named.get(win32.normalize(path).toLowerCase()) : undefined;
    return {
      isFile: async (path) => {
        const found = real(path);
        return found !== undefined && Object.hasOwn(files, found);
      },
      real: async (path) => real(path),
      head: async (path, length) => {
        const found = real(path);
        if (found === undefined || !Object.hasOwn(files, found)) return undefined;
        return Buffer.from(files[found]!, "utf8").subarray(0, length);
      },
    };
  }
  const WINDOWS = { platform: "win32" as const, exists: () => false };
  const look = (path: string, files: Record<string, string>, programPath?: string) =>
    findPi({ Path: path }, programPath, WINDOWS, madeUp(files));

  it("#6986: npm's pi.cmd is followed to Node and pi's script, so a stop ends pi itself", async () => {
    const files = {
      [`${NPM}\\pi.cmd`]: npmScriptLauncher(SCRIPT),
      [`${NPM}\\${SCRIPT}`]: "made-up script",
      [`${NODE}\\node.exe`]: "made-up program",
    };
    expect(await look(`${NPM};${NODE}`, files)).toEqual({
      path: `${NODE}\\node.exe`,
      script: `${NPM}\\${SCRIPT}`,
    });
    // The Node beside the launcher comes first, as the launcher takes it.
    const beside = { ...files, [`${NPM}\\node.exe`]: "made-up program" };
    expect(await look(`${NPM};${NODE}`, beside)).toEqual({
      path: `${NPM}\\node.exe`,
      script: `${NPM}\\${SCRIPT}`,
    });
    // Started so, Node's arguments are pi's script, then pi's own.
    const launch = piLaunch(
      (await look(`${NPM};${NODE}`, files))!,
      ["--mode", "rpc"],
      { cwd: "C:\\work", env: {} },
      WINDOWS,
    );
    expect(launch).toMatchObject({
      command: `${NODE}\\node.exe`,
      args: [`${NPM}\\${SCRIPT}`, "--mode", "rpc"],
    });
  });

  it("#6986: pi.exe is started as it is, and a launcher pi can't be followed through runs through cmd.exe", async () => {
    const own = "C:\\Users\\sam\\.pi\\agent\\bin";
    expect(await look(`${own};${NPM}`, { [`${own}\\pi.exe`]: "made-up program" })).toEqual({
      path: `${own}\\pi.exe`,
    });
    // pi's own installer's launcher starts another Node program: it is started as it is.
    const managed = { [`${own}\\pi.cmd`]: '@"%node%" "%~dp0pi-launcher.js" %*\r\n' };
    const found = await look(own, managed);
    expect(found).toEqual({ path: `${own}\\pi.cmd` });
    const launch = piLaunch(found!, ["--session-id", "a b"], { cwd: "C:\\work", env: {} }, WINDOWS);
    expect(launch).toMatchObject({
      command: "cmd.exe",
      // Each argument quoted for cmd.exe, which reads the line once more.
      args: ["/d", "/s", "/c", `"${own}\\pi.cmd ^"--session-id^" ^"a^ b^""`],
      windowsVerbatimArguments: true,
    });
    // npm's launcher of another script is not followed either.
    const other = {
      [`${NPM}\\pi.cmd`]: npmScriptLauncher("node_modules\\other\\cli.js"),
      [`${NPM}\\node_modules\\other\\cli.js`]: "made-up script",
      [`${NODE}\\node.exe`]: "made-up program",
    };
    expect(await look(`${NPM};${NODE}`, other)).toEqual({ path: `${NPM}\\pi.cmd` });
  });

  it("#6986: only a folder that names its drive looks for pi, and an explicit pi never falls back", async () => {
    const files = { "C:\\tools\\pi.exe": "made-up program" };
    expect(await look("tools;.\\bin", files)).toBeUndefined();
    expect(await look("C:\\tools", files, "relative\\pi.exe")).toBeUndefined();
    expect(await look("C:\\tools", files, "C:\\elsewhere\\pi.exe")).toBeUndefined();
    expect(await look("", files, "C:\\tools\\pi.exe")).toEqual({ path: "C:\\tools\\pi.exe" });
  });
});

describe("#6986: a look that can't finish", () => {
  it("#6986: a look stopped before it starts could not look, and runs nothing", async () => {
    const fake = onFake();
    const stop = new AbortController();
    stop.abort();
    expect(await fake.adapter.look(fake.look({ signal: stop.signal }))).toBe(COULD_NOT_LOOK);
    expect(fake.starts()).toEqual([]);
  });

  it("#6986: a look that finished leaves nothing listening for its stop", async () => {
    const fake = onFake();
    const stop = new AbortController();
    expect(await fake.adapter.look(fake.look({ signal: stop.signal }))).toMatchObject({
      found: true,
      signedIn: true,
    });
    expect(getEventListeners(stop.signal, "abort")).toEqual([]);
  });
});

/** pi on the other end of the transport, scripted: the test says what it writes, and when. */
class ScriptedPi {
  readonly sent: Record<string, unknown>[] = [];
  /** Commands answered as soon as they are sent, with this data. */
  readonly answers = new Map<string, unknown>();
  readonly #frames = new Set<(frame: unknown) => void>();
  readonly #exits = new Set<(exit: ProgramExit) => void>();
  #exited: ProgramExit | undefined;
  readonly process: CodexProcess = {
    transport: {
      send: (frame) => {
        const command = frame as Record<string, unknown>;
        this.sent.push(command);
        const type = String(command.type);
        if (this.answers.has(type)) this.answer(command, this.answers.get(type));
      },
      onFrame: (listener) => {
        this.#frames.add(listener);
        return () => this.#frames.delete(listener);
      },
      onExit: (listener) => {
        this.#exits.add(listener);
        if (this.#exited) listener(this.#exited);
        return () => this.#exits.delete(listener);
      },
    },
    stop: () => this.exit({ status: "cancelled" }),
    leave: (done) => {
      this.left = done;
      this.exit({ status: "success" });
    },
  };

  /** Writes `frames` in one read. */
  write(...frames: unknown[]): void {
    for (const frame of frames) for (const listener of [...this.#frames]) listener(frame);
  }

  answer(command: Record<string, unknown>, data?: unknown): void {
    const response = { id: command.id, type: "response", command: command.type, success: true };
    this.write(data === undefined ? response : { ...response, data });
  }

  /** The last command of `type` sent. */
  last(type: string): Record<string, unknown> {
    return this.sent.filter((command) => command.type === type).at(-1)!;
  }

  count(type: string): number {
    return this.sent.filter((command) => command.type === type).length;
  }

  /** What the session waited on as it let pi go. */
  left: Promise<unknown> | undefined;

  exit(exit: ProgramExit): void {
    if (this.#exited) return;
    this.#exited = exit;
    for (const listener of [...this.#exits]) listener(exit);
  }
}

describe("#6986: a pi session on a scripted pi", () => {
  async function scripted() {
    const pi = new ScriptedPi();
    pi.answers.set("get_state", {
      model: { provider: "fake", id: "quick" },
      thinkingLevel: "off",
      sessionId: "conv-1",
      messageCount: 0,
    });
    const clock = new ManualClock();
    const adapter = new PiAdapter({
      start: () => pi.process,
      clock,
      newId: () => "conv-1",
    });
    const session = await adapter.openSession({
      cwd: tempDir("pi-work-"),
      instructions: "",
      env: {},
    });
    const heard = new Heard(session);
    await session.startTurn({ turnId: "t1", text: "hello", files: [] });
    return { pi, session, heard, clock };
  }

  it("#6986: a prompt's answer and its whole run read at once end the turn", async () => {
    const { pi, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    pi.write(
      { type: "agent_start" },
      {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hi." },
      },
      { type: "agent_settled", aborted: false },
    );
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(of(heard, "message", "t1").at(-1)).toMatchObject({ text: "Hi.", streaming: false });
  });

  it("#6986: words pi queued are taken when its queue says so, and a stop's emptied queue takes none", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    const taken = session.steerTurn({ text: "more" });
    // pi says its queue changed before it answers.
    pi.write({ type: "queue_update", steering: ["more"], followUp: [] });
    pi.answer(pi.last("steer"), { disposition: "queued" });
    pi.write({ type: "queue_update", steering: [], followUp: [] });
    await taken;

    const dropped = session.steerTurn({ text: "and more" });
    pi.write({ type: "queue_update", steering: ["and more"], followUp: [] });
    pi.answer(pi.last("steer"), { disposition: "queued" });
    const stopping = session.interruptTurn();
    expect(pi.sent.slice(-2).map((command) => command.type)).toEqual(["clear_queue", "abort"]);
    pi.answer(pi.last("clear_queue"), { steering: ["and more"], followUp: [] });
    pi.write({ type: "queue_update", steering: [], followUp: [] });
    pi.write({ type: "agent_settled", aborted: true });
    pi.answer(pi.last("abort"));
    await stopping;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    await expect(dropped).rejects.toThrow("pi's run ended before it took the words");
  });

  it("#6986: words sent just before a stop that land after its emptying are taken out once the run settles", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    const words = session.steerTurn({ text: "more" });
    void words.catch(() => undefined);
    const stopping = session.interruptTurn();
    expect(pi.sent.slice(-3).map((command) => command.type)).toEqual([
      "steer",
      "clear_queue",
      "abort",
    ]);
    // pi empties its queue before the words land in it.
    pi.answer(pi.last("clear_queue"), { steering: [], followUp: [] });
    pi.write({ type: "queue_update", steering: ["more"], followUp: [] });
    pi.answer(pi.last("steer"), { disposition: "queued" });
    pi.write({ type: "agent_settled", aborted: true });
    pi.answer(pi.last("abort"));
    await stopping;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    // Taken out again, and the next prompt waits for that.
    expect(pi.count("clear_queue")).toBe(2);
    expect(pi.sent.at(-1)).toMatchObject({ type: "clear_queue" });
    const next = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await flush();
    expect(pi.count("prompt")).toBe(1);
    pi.answer(pi.last("clear_queue"), { steering: ["more"], followUp: [] });
    await next;
    expect(pi.count("prompt")).toBe(2);
  });

  it("#6986: words pi holds when it refuses a stop's emptying are taken out once the run settles", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    const words = session.steerTurn({ text: "more" });
    pi.write({ type: "queue_update", steering: ["more"], followUp: [] });
    pi.answer(pi.last("steer"), { disposition: "queued" });
    const stopping = session.interruptTurn();
    const clear = pi.last("clear_queue");
    pi.write({
      id: clear.id,
      type: "response",
      command: "clear_queue",
      success: false,
      error: "No",
    });
    pi.write({ type: "agent_settled", aborted: true });
    pi.answer(pi.last("abort"));
    await stopping;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    await expect(words).rejects.toThrow("pi's run ended before it took the words");
    expect(pi.count("clear_queue")).toBe(2);
    expect(pi.sent.at(-1)).toMatchObject({ type: "clear_queue" });
    const next = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await flush();
    expect(pi.count("prompt")).toBe(1);
    pi.answer(pi.last("clear_queue"), { steering: ["more"], followUp: [] });
    await next;
    expect(pi.count("prompt")).toBe(2);
  });

  it("#6986: words pi's queue showed that a stop's emptying didn't find were taken", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    let firstTaken = false;
    const first = session.steerTurn({ text: "one", taken: () => (firstTaken = true) });
    pi.write({ type: "queue_update", steering: ["one"], followUp: [] });
    pi.answer(pi.last("steer"), { disposition: "queued" });
    await flush();
    const second = session.steerTurn({ text: "two" });
    pi.write({ type: "queue_update", steering: ["one", "two"], followUp: [] });
    pi.answer(pi.last("steer"), { disposition: "queued" });
    const stopping = session.interruptTurn();
    // pi took the first words just as the stop came: its queue says so only as the stop empties it.
    pi.write({ type: "queue_update", steering: ["two"], followUp: [] });
    pi.answer(pi.last("clear_queue"), { steering: ["two"], followUp: [] });
    pi.write({ type: "queue_update", steering: [], followUp: [] });
    pi.write({ type: "agent_settled", aborted: true });
    pi.answer(pi.last("abort"));
    await stopping;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    await first;
    expect(firstTaken).toBe(true);
    await expect(second).rejects.toThrow("pi's run ended before it took the words");
  });

  it("#6986: words pi ends before answering, once their turn has ended, may have been taken", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    const late = session.steerTurn({ text: "too late" });
    pi.write({ type: "agent_settled", aborted: false });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    pi.exit({ status: "error", error: new Error("made-up crash") });
    await expect(late).rejects.toBeInstanceOf(UnansweredError);
  });

  it("#6986: words pi never answers, once their turn has ended, may have been taken, and the next turn fails", async () => {
    const { pi, session, heard, clock } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    const late = session.steerTurn({ text: "too late" });
    void late.catch(() => undefined);
    pi.write({ type: "agent_settled", aborted: false });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    const next = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await flush();
    clock.pass(LATE_WORDS_WAIT_MS);
    await expect(late).rejects.toBeInstanceOf(UnansweredError);
    await next;
    // They could still join the next run: it never starts.
    expect(await heard.ended("t2")).toMatchObject({
      outcome: "failed",
      failure: { kind: "other", message: "pi didn't answer words sent into the last turn" },
    });
    expect(pi.count("prompt")).toBe(1);
    expect(heard.of("session").at(-1)).toMatchObject({ status: "closed" });
  });

  it("#6986: a reply cut off by a stop is shown unfinished, and its thinking interrupted", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    pi.write(
      { type: "agent_start" },
      {
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Hmm" },
      },
      {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "The first half" },
      },
    );
    const stopping = session.interruptTurn();
    // pi ends the reply as aborted, with what it had said, before its run settles.
    pi.write({
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Hmm" },
          { type: "text", text: "The first half" },
        ],
        stopReason: "aborted",
        errorMessage: "Request was aborted",
      },
    });
    pi.answer(pi.last("abort"));
    pi.write({ type: "agent_settled", aborted: true });
    await stopping;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    expect(of(heard, "message", "t1").at(-1)).toMatchObject({
      text: "The first half",
      streaming: false,
      unfinished: true,
    });
    expect(heard.of("work_item").at(-1)).toMatchObject({ status: "interrupted" });
  });

  it("#6986: a close during a run that pi ends before answering its abort waits no longer", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    await session.close();
    expect(pi.last("abort")).toMatchObject({ id: "clawtrate-close" });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    let waited = true;
    void pi.left?.then(() => {
      waited = false;
    });
    await flush();
    expect(pi.left).toBeDefined();
    expect(waited).toBe(false);
  });

  it("#6986: words pi took are taken though it has not yet answered words sent after them", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    let firstTaken = false;
    const first = session.steerTurn({ text: "one" }).then(() => {
      firstTaken = true;
    });
    pi.write({ type: "queue_update", steering: ["one"], followUp: [] });
    pi.answer(pi.last("steer"), { disposition: "queued" });
    await flush();
    const second = session.steerTurn({ text: "two" });
    pi.write({ type: "queue_update", steering: ["one", "two"], followUp: [] });
    pi.write({ type: "queue_update", steering: ["two"], followUp: [] });
    await first;
    expect(firstTaken).toBe(true);
    pi.answer(pi.last("steer"), { disposition: "queued" });
    pi.write({ type: "queue_update", steering: [], followUp: [] });
    await second;
    pi.write({ type: "agent_settled", aborted: false });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
  });

  it("#6986: words pi queued once its run had settled are taken out of its queue before the next prompt", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    const late = session.steerTurn({ text: "too late" });
    let settled = false;
    void late.catch(() => (settled = true));
    const words = pi.last("steer");
    expect(words).toMatchObject({ message: "too late" });
    pi.write({ type: "agent_settled", aborted: false });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    // pi runs on and hasn't answered them: they wait for its answer.
    await flush();
    expect(settled).toBe(false);
    const next = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await flush();
    expect(pi.count("prompt")).toBe(1);
    // pi queued them for whatever runs next: they are surely not taken, and are taken out first.
    pi.answer(words, { disposition: "queued" });
    expect(pi.sent.at(-1)).toMatchObject({ type: "clear_queue" });
    await expect(late).rejects.toThrow("pi's run ended before it took the words");
    await expect(late).rejects.not.toBeInstanceOf(UnansweredError);
    await flush();
    expect(pi.count("prompt")).toBe(1);
    pi.answer(pi.last("clear_queue"), { steering: ["too late"], followUp: [] });
    await next;
    expect(pi.count("prompt")).toBe(2);
    expect(pi.last("prompt")).toMatchObject({ message: "again" });
  });

  it("#6986: words a finished run never took fail, and are taken out of pi's queue", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    let taken = false;
    const words = session.steerTurn({ text: "more", taken: () => (taken = true) });
    pi.write({ type: "queue_update", steering: ["more"], followUp: [] });
    pi.answer(pi.last("steer"), { disposition: "queued" });
    pi.write({ type: "agent_settled", aborted: false });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    await expect(words).rejects.toThrow("pi's run ended before it took the words");
    expect(taken).toBe(false);
    expect(pi.sent.at(-1)).toMatchObject({ type: "clear_queue" });
  });

  it("#6986: pi that won't empty its queue of words that came too late fails the next turn, and ends", async () => {
    const { pi, session, heard, clock } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    const late = session.steerTurn({ text: "too late" });
    const words = pi.last("steer");
    pi.write({ type: "agent_settled", aborted: false });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    pi.answer(words, { disposition: "queued" });
    await expect(late).rejects.toThrow("pi's run ended before it took the words");
    const next = session.startTurn({ turnId: "t2", text: "again", files: [] });
    await flush();
    clock.pass(CANCEL_WAIT_MS);
    await next;
    expect(await heard.ended("t2")).toMatchObject({
      outcome: "failed",
      failure: { kind: "other", message: "pi didn't empty its queue of words that came too late" },
    });
    expect(pi.count("prompt")).toBe(1);
    expect(heard.of("session").at(-1)).toMatchObject({ status: "closed" });
  });

  it("#6986: pi that refuses to empty its queue of words that came too late fails the next turn", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    const late = session.steerTurn({ text: "too late" });
    const words = pi.last("steer");
    pi.write({ type: "agent_settled", aborted: false });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    pi.answer(words, { disposition: "queued" });
    await expect(late).rejects.toThrow("pi's run ended before it took the words");
    const next = session.startTurn({ turnId: "t2", text: "again", files: [] });
    const clear = pi.last("clear_queue");
    pi.write({
      id: clear.id,
      type: "response",
      command: "clear_queue",
      success: false,
      error: "No",
    });
    await next;
    expect(await heard.ended("t2")).toMatchObject({
      outcome: "failed",
      failure: { kind: "other", message: "pi didn't empty its queue of words that came too late" },
    });
    expect(pi.count("prompt")).toBe(1);
  });

  for (const [case_, state] of [
    ["pi names another conversation", { sessionId: "conv-other", messageCount: 4 }],
    ["pi doesn't say how many messages it holds", { sessionId: "conv-1" }],
    ["pi holds no message", { sessionId: "conv-1", messageCount: 0 }],
  ] as const) {
    it(`#6986: a conversation pi doesn't prove it holds is gone: ${case_}`, async () => {
      const pi = new ScriptedPi();
      pi.answers.set("get_state", { model: { provider: "fake", id: "quick" }, ...state });
      const adapter = new PiAdapter({ start: () => pi.process, clock: new ManualClock() });
      const session = await adapter.openSession({
        cwd: tempDir("pi-work-"),
        instructions: "",
        env: {},
        resumeSessionId: "conv-1",
      });
      const heard = new Heard(session);
      expect(await heard.nextOf("session")).toMatchObject({
        status: "ready",
        conversationGone: true,
      });
      // The history goes with the first prompt, as to a new conversation.
      await session.startTurn({ turnId: "t1", text: "hi", files: [], history: "Said before." });
      expect(String(pi.last("prompt").message)).toContain("Said before.");
      await session.close();
    });
  }

  it("#6986: a conversation pi names by the id asked for, with messages in it, goes on", async () => {
    const pi = new ScriptedPi();
    pi.answers.set("get_state", {
      model: { provider: "fake", id: "quick" },
      sessionId: "conv-1",
      messageCount: 2,
    });
    const adapter = new PiAdapter({ start: () => pi.process, clock: new ManualClock() });
    const session = await adapter.openSession({
      cwd: tempDir("pi-work-"),
      instructions: "",
      env: {},
      resumeSessionId: "conv-1",
    });
    const ready = await new Heard(session).nextOf("session");
    expect(ready).toMatchObject({ status: "ready", agentSessionId: "conv-1" });
    expect(ready).not.toHaveProperty("conversationGone");
    await session.startTurn({ turnId: "t1", text: "hi", files: [], history: "Said before." });
    expect(String(pi.last("prompt").message)).not.toContain("Said before.");
    await session.close();
  });

  it("#6986: a turn stopped while pi was being set to its model leaves the next on the model it asks for", async () => {
    const pi = new ScriptedPi();
    const on = (id: string) => ({
      model: { provider: "fake", id },
      thinkingLevel: "off",
      sessionId: "conv-1",
      messageCount: 0,
    });
    pi.answers.set("get_state", on("quick"));
    const adapter = new PiAdapter({
      start: () => pi.process,
      clock: new ManualClock(),
      newId: () => "conv-1",
    });
    const session = await adapter.openSession({
      cwd: tempDir("pi-work-"),
      instructions: "",
      env: {},
    });
    const heard = new Heard(session);
    const first = session.startTurn({
      turnId: "t1",
      text: "deep",
      files: [],
      choice: { model: "fake/deep", fast: false },
    });
    await flush();
    const toDeep = pi.last("set_model");
    expect(toDeep).toMatchObject({ provider: "fake", modelId: "deep" });
    await session.interruptTurn();
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });

    const second = session.startTurn({
      turnId: "t2",
      text: "quick",
      files: [],
      choice: { model: "fake/quick", fast: false },
    });
    await flush();
    // Nothing of the next turn goes out until pi has said what the stopped one had it set to.
    expect(pi.count("set_model")).toBe(1);
    pi.answers.set("get_state", on("deep"));
    pi.answer(toDeep);
    await first;
    await flush();
    const toQuick = pi.last("set_model");
    expect(toQuick).toMatchObject({ provider: "fake", modelId: "quick" });
    pi.answers.set("get_state", on("quick"));
    pi.answer(toQuick);
    await second;
    expect(pi.count("prompt")).toBe(1);
    expect(pi.last("prompt")).toMatchObject({ message: "quick" });
    expect(of(heard, "turn_settings", "t2")).toEqual([
      { type: "turn_settings", turnId: "t2", model: "fake/quick", effort: "off" },
    ]);
    await session.close();
  });

  it("#6986: a stop that pi ends during ends the turn stopped", async () => {
    const { pi, session, heard } = await scripted();
    pi.answer(pi.last("prompt"), { disposition: "started" });
    const stopping = session.interruptTurn();
    pi.exit({ status: "error", error: new Error("made-up crash") });
    await stopping;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    expect(heard.of("session").at(-1)).toMatchObject({ status: "closed" });
  });

  it("#6986: the engine's extension failing under a path pi spells its own way still says the tool server failed", async () => {
    const { pi, heard } = await scripted();
    const failed = {
      type: "extension_error",
      extensionPath: "/elsewhere/clawtrate-tools.ts",
      event: "session_start",
      error: PI_TOOLS_NOT_ADDED,
    };
    pi.write(failed, failed, {
      type: "extension_error",
      extensionPath: "/elsewhere/other.ts",
      event: "tool_call",
      error: "Oops",
    });
    expect(heard.of("notice").map(({ notice }) => notice)).toEqual([
      { kind: "tool_server_failed", name: "clawtrate" },
      { kind: "warning", text: "An extension of pi's failed: Oops" },
    ]);
  });
});
