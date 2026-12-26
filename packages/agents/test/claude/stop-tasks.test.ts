// What a Stop asks Claude Code to end besides its turn (#4312): every helper agent it runs, and every
// command but one an earlier turn started. A stand-in for the SDK's query plays hand-made frames,
// typed from the SDK. A Node child stands in for the local program in the exit test. No real Claude Code
// has been seen doing any of this: these frames are what the SDK's types say it sends. And, of a
// session kept to the bot's folder, what its helpers may do and the tools it may start with.
import { randomUUID } from "node:crypto";
import type {
  Options,
  SDKBackgroundTasksChangedMessage,
  SDKControlInitializeResponse,
  SDKMessage,
  SDKResultMessage,
  SDKTaskNotificationMessage,
  SDKTaskStartedMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  ClaudeAdapter,
  STOP_TASKS_WAIT_MS,
  type AgentEvent,
  type AgentSession,
  type Clock,
} from "../../src/index.ts";
import { KEPT_TOOLS } from "../../src/claude/asks.ts";
import type { QueryLike, RunQuery } from "../../src/claude/launch.ts";
import { AsyncQueue } from "../../src/claude/queue.ts";
import { ASKS_EVERY_TIME_FROM } from "../../src/claude/version.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { claude, saysVersion } from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));
afterAll(() => claude.remove());

const SESSION = "s1";

/** Waits that end only when the test passes their time. */
class HeldClock implements Clock {
  #waits: { ms: number; resolve: () => void }[] = [];
  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.#waits.push({ ms, resolve }));
  }
  pass(ms: number): void {
    const due = this.#waits.filter((wait) => wait.ms === ms);
    this.#waits = this.#waits.filter((wait) => wait.ms !== ms);
    for (const wait of due) wait.resolve();
  }
}

/** One query the adapter opened: what it was sent, and the frames the test has it say. */
interface Opened {
  readonly options: Options;
  readonly prompts: SDKUserMessage[];
  readonly stopped: string[];
  interrupts: number;
  closed: boolean;
  say(frame: unknown): void;
}

function program(options: { initializing?: Promise<void>; change?: Promise<void> } = {}) {
  const clock = new HeldClock();
  const queries: Opened[] = [];
  const run: RunQuery = ({ prompt, options: given }) => {
    const out = new AsyncQueue<SDKMessage>();
    const opened: Opened = {
      options: given,
      prompts: [],
      stopped: [],
      interrupts: 0,
      closed: false,
      say: (frame) => out.push(frame as SDKMessage),
    };
    queries.push(opened);
    void (async () => {
      for await (const message of prompt) opened.prompts.push(message);
    })();
    const query: QueryLike = {
      [Symbol.asyncIterator]: () => out,
      interrupt: async () => {
        opened.interrupts += 1;
        return undefined;
      },
      stopTask: async (taskId) => {
        opened.stopped.push(taskId);
      },
      setModel: async () => options.change,
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      ...(options.initializing && {
        initializationResult: async () => {
          await options.initializing;
          return { commands: [] } as unknown as SDKControlInitializeResponse;
        },
      }),
      close: () => {
        opened.closed = true;
        out.end();
      },
    };
    return query;
  };
  const adapter = new ClaudeAdapter({
    run,
    newUuid: randomUUID,
    clock,
    startProgram: saysVersion(() => ASKS_EVERY_TIME_FROM),
    managedToolServersPath: "/nowhere/managed-mcp.json",
  });
  return { adapter, clock, queries, query: () => queries.at(-1)! };
}

type Program = ReturnType<typeof program>;

/** Lets every promise already settled run on. Counted in turns of the event loop, never in time. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

class Heard {
  readonly events: AgentEvent[] = [];
  constructor(session: AgentSession) {
    session.subscribe((event) => this.events.push(event));
  }
  ended(turnId: string) {
    return this.events.filter((event) => event.type === "turn_ended" && event.turnId === turnId);
  }
  closed() {
    return this.events.filter((event) => event.type === "session" && event.status === "closed");
  }
}

async function open(p: Program, more: Record<string, unknown> = {}) {
  const session = await p.adapter.openSession({
    cwd: "/tmp",
    instructions: "",
    env: { PATH: claude.dir },
    ...more,
  });
  return { session, heard: new Heard(session) };
}

const begun = (uuid: string) => ({
  type: "command_lifecycle",
  state: "started",
  command_uuid: uuid,
  uuid: randomUUID(),
  session_id: SESSION,
});

function result(uuid: string, stopped = false): SDKResultMessage {
  const base = {
    type: "result",
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
    user_message_uuids: [uuid],
    uuid: randomUUID(),
    session_id: SESSION,
  };
  return (stopped
    ? { ...base, subtype: "error_during_execution", is_error: true, errors: [] }
    : {
        ...base,
        subtype: "success",
        is_error: false,
        result: "ok",
      }) as unknown as SDKResultMessage;
}

type Kind = "local_agent" | "local_bash";

const started = (id: string, type: Kind, background = true): SDKTaskStartedMessage => ({
  type: "system",
  subtype: "task_started",
  task_id: id,
  tool_use_id: `toolu_${id}`,
  description: id,
  is_backgrounded: background,
  task_type: type,
  uuid: randomUUID(),
  session_id: SESSION,
});

const notified = (id: string, status: "completed" | "stopped" = "stopped") =>
  ({
    type: "system",
    subtype: "task_notification",
    task_id: id,
    tool_use_id: `toolu_${id}`,
    status,
    output_file: "",
    summary: id,
    uuid: randomUUID(),
    session_id: SESSION,
  }) as unknown as SDKTaskNotificationMessage;

const listed = (tasks: [string, Kind][]): SDKBackgroundTasksChangedMessage =>
  ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: tasks.map(([task_id, task_type]) => ({ task_id, task_type, description: task_id })),
    uuid: randomUUID(),
    session_id: SESSION,
  }) as unknown as SDKBackgroundTasksChangedMessage;

/** Starts `turnId` and has Claude Code take its prompt; gives the prompt's uuid. */
async function begin(p: Program, session: AgentSession, turnId: string): Promise<string> {
  const before = p.query().prompts.length;
  await session.startTurn({ turnId, text: "Go", files: [] });
  await flush();
  const prompt = p.query().prompts[before];
  expect(prompt, "the turn's prompt reached Claude Code").toBeDefined();
  p.query().say(begun(prompt!.uuid!));
  await flush();
  return prompt!.uuid!;
}

/** A turn that runs and finishes, leaving behind what `frames` started. */
async function finishedRun(p: Program, session: AgentSession, turnId: string, frames: unknown[]) {
  const uuid = await begin(p, session, turnId);
  for (const frame of frames) p.query().say(frame);
  p.query().say(result(uuid));
  await flush();
}

it("#6117: a Claude session reports the local program's exit separately from closing the query", async () => {
  const p = program();
  const ended = Promise.withResolvers<true>();
  const { session } = await open(p, { programStarted: ended.resolve });
  const child = p.query().options.spawnClaudeCodeProcess!({
    command: process.execPath,
    args: ["-e", "process.stdin.resume()"],
    env: {},
    signal: new AbortController().signal,
  });
  try {
    await session.close();
    expect(p.query().closed).toBe(true);
    await flush();
    expect(await Promise.race([ended.promise, false])).toBe(false);
  } finally {
    child.stdin.end();
  }
  expect(await ended.promise).toBe(true);
  expect(child.exitCode).toBe(0);
});

describe("what a Stop asks Claude Code to end (#4312)", () => {
  it("#4312: declares that each task is stopped on its own, so a Stop ends only the turn by itself", async () => {
    const p = program();
    await open(p);
    expect(p.query().options).toMatchObject({ perTaskStopAffordance: true });
  });

  it("#4312: asks to end this run's helper and command, and ends the turn once Claude Code says both ended", async () => {
    const p = program();
    const { session, heard } = await open(p);
    const uuid = await begin(p, session, "t1");
    p.query().say(started("helper", "local_agent"));
    p.query().say(started("server", "local_bash"));
    await flush();
    const stopping = session.interruptTurn();
    await flush();
    expect(p.query().interrupts).toBe(1);
    expect(p.query().stopped).toEqual(["helper", "server"]);
    p.query().say(result(uuid, true));
    p.query().say(notified("helper"));
    await flush();
    // The turn waits for the command too: a message sent meanwhile waits behind it.
    expect(heard.ended("t1")).toEqual([]);
    await expect(session.startTurn({ turnId: "t2", text: "Next", files: [] })).rejects.toThrow(
      /still running/,
    );
    p.query().say(notified("server"));
    await stopping;
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "stopped" }]);
    expect(p.query().closed).toBe(false);
    expect(heard.closed()).toEqual([]);
  });

  it("#4312: ends the program when Claude Code never says they ended, and a later message opens it again", async () => {
    const p = program();
    const { session, heard } = await open(p);
    const uuid = await begin(p, session, "t1");
    p.query().say(started("helper", "local_agent"));
    await flush();
    const stopping = session.interruptTurn();
    await flush();
    p.query().say(result(uuid, true));
    await flush();
    expect(heard.ended("t1")).toEqual([]);
    p.clock.pass(STOP_TASKS_WAIT_MS);
    await stopping;
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "stopped" }]);
    // The helper lives inside the program: ending the program ends it.
    expect(p.query().closed).toBe(true);
    expect(heard.closed()).toHaveLength(1);
    await expect(session.startTurn({ turnId: "t2", text: "Next", files: [] })).rejects.toThrow(
      /closed/,
    );
    // The engine opens a session again for the next message: a program of its own.
    const again = await open(p);
    await finishedRun(p, again.session, "t2", []);
    expect(p.queries).toHaveLength(2);
    expect(again.heard.ended("t2")).toMatchObject([{ outcome: "finished" }]);
  });

  it("#4312: waits for nothing when no helper or command runs", async () => {
    const p = program();
    const { session, heard } = await open(p);
    const uuid = await begin(p, session, "t1");
    const stopping = session.interruptTurn();
    await flush();
    p.query().say(result(uuid, true));
    await stopping;
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "stopped" }]);
    expect(p.query().stopped).toEqual([]);
    // The turn ended with the result, before any time passed; passing it then does nothing.
    p.clock.pass(STOP_TASKS_WAIT_MS);
    await flush();
    expect(p.query().closed).toBe(false);
    expect(heard.closed()).toEqual([]);
  });

  it("#4312: the wait counts from the Stop, also for a helper that starts after it", async () => {
    const p = program();
    const { session, heard } = await open(p);
    const uuid = await begin(p, session, "t1");
    const stopping = session.interruptTurn();
    await flush();
    p.query().say(started("late-helper", "local_agent", true));
    p.query().say(result(uuid, true));
    await flush();
    expect(p.query().stopped).toEqual(["late-helper"]);
    expect(heard.ended("t1")).toEqual([]);
    p.clock.pass(STOP_TASKS_WAIT_MS);
    await stopping;
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "stopped" }]);
    expect(p.query().closed).toBe(true);
  });

  it("#4312: a turn Claude Code answers for only after the wait ends then, with its program", async () => {
    const p = program();
    const { session, heard } = await open(p);
    const uuid = await begin(p, session, "t1");
    p.query().say(started("helper", "local_agent"));
    await flush();
    const stopping = session.interruptTurn();
    await flush();
    // Unanswered, the turn is the engine's to close when its own wait for the Stop runs out.
    p.clock.pass(STOP_TASKS_WAIT_MS);
    await flush();
    expect(heard.ended("t1")).toEqual([]);
    expect(p.query().closed).toBe(false);
    p.query().say(result(uuid, true));
    await stopping;
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "stopped" }]);
    expect(p.query().closed).toBe(true);
  });

  it("#4312: an older Claude Code that ends everything by itself ends the turn without the wait", async () => {
    const p = program();
    const { session, heard } = await open(p);
    await finishedRun(p, session, "t1", [started("earlier-server", "local_bash")]);
    const uuid = await begin(p, session, "t2");
    p.query().say(started("helper", "local_agent"));
    await flush();
    const stopping = session.interruptTurn();
    await flush();
    // It doesn't know the declaration: its interrupt ends every task, the earlier server too.
    p.query().say(notified("earlier-server"));
    p.query().say(notified("helper"));
    p.query().say(result(uuid, true));
    await stopping;
    expect(heard.ended("t2")).toEqual([{ type: "turn_ended", turnId: "t2", outcome: "stopped" }]);
    expect(p.query().stopped).toEqual(["helper"]);
    expect(p.query().closed).toBe(false);
  });

  it("#4312: asks to end a helper an earlier run started and left running", async () => {
    const p = program();
    const { session, heard } = await open(p);
    await finishedRun(p, session, "t1", [started("researcher", "local_agent")]);
    const uuid = await begin(p, session, "t2");
    const stopping = session.interruptTurn();
    await flush();
    expect(p.query().stopped).toEqual(["researcher"]);
    p.query().say(result(uuid, true));
    p.query().say(notified("researcher"));
    await stopping;
    expect(heard.ended("t2")).toMatchObject([{ outcome: "stopped" }]);
  });

  it("#4312: leaves running a command an earlier run started, and stops this run's", async () => {
    const p = program();
    const { session, heard } = await open(p);
    await finishedRun(p, session, "t1", [started("dev-server", "local_bash")]);
    const uuid = await begin(p, session, "t2");
    p.query().say(started("build", "local_bash"));
    await flush();
    const stopping = session.interruptTurn();
    await flush();
    expect(p.query().stopped).toEqual(["build"]);
    p.query().say(result(uuid, true));
    p.query().say(notified("build"));
    await stopping;
    expect(heard.ended("t2")).toMatchObject([{ outcome: "stopped" }]);
    // A later Stop spares it too.
    const later = await begin(p, session, "t3");
    const again = session.interruptTurn();
    await flush();
    p.query().say(result(later, true));
    await again;
    expect(p.query().stopped).toEqual(["build"]);
  });

  it("#4312: stops a command it never saw start, as one only listed among those running", async () => {
    const p = program();
    const { session } = await open(p);
    await finishedRun(p, session, "t1", [listed([["unknown", "local_bash"]])]);
    const uuid = await begin(p, session, "t2");
    const stopping = session.interruptTurn();
    await flush();
    expect(p.query().stopped).toEqual(["unknown"]);
    p.query().say(result(uuid, true));
    // Left out of the next list: it ended.
    p.query().say(listed([]));
    await stopping;
  });

  it("#4312: asks once for two Stops in a row, and both hear the turn end", async () => {
    const p = program();
    const { session, heard } = await open(p);
    const uuid = await begin(p, session, "t1");
    p.query().say(started("helper", "local_agent"));
    await flush();
    const first = session.interruptTurn();
    const second = session.interruptTurn();
    await flush();
    expect(p.query().interrupts).toBe(1);
    expect(p.query().stopped).toEqual(["helper"]);
    p.query().say(result(uuid, true));
    p.query().say(notified("helper"));
    await Promise.all([first, second]);
    expect(heard.ended("t1")).toHaveLength(1);
  });

  it("#4312: a Stop while the session is still opening sends nothing until Claude Code takes the turn", async () => {
    const ready = Promise.withResolvers<void>();
    const p = program({ initializing: ready.promise });
    const { session, heard } = await open(p);
    await session.startTurn({ turnId: "t1", text: "Go", files: [] });
    const stopping = session.interruptTurn();
    await flush();
    expect(p.query().interrupts).toBe(0);
    expect(p.query().stopped).toEqual([]);
    ready.resolve();
    await flush();
    const uuid = p.query().prompts[0]!.uuid!;
    p.query().say(begun(uuid));
    await flush();
    expect(p.query().interrupts).toBe(1);
    p.query().say(result(uuid, true));
    await stopping;
    expect(heard.ended("t1")).toMatchObject([{ outcome: "stopped" }]);
    expect(p.query().stopped).toEqual([]);
  });

  it("#4312: a Stop while the turn's model is being changed waits for an earlier helper, and never sends the prompt", async () => {
    const change = Promise.withResolvers<void>();
    const p = program({ change: change.promise });
    const { session, heard } = await open(p);
    await finishedRun(p, session, "t1", [started("helper", "local_agent")]);
    const starting = session.startTurn({
      turnId: "t2",
      text: "Go",
      files: [],
      choice: { model: "other", fast: false },
    });
    const stopping = session.interruptTurn();
    await flush();
    expect(p.query().stopped).toEqual(["helper"]);
    expect(heard.ended("t2")).toEqual([]);
    p.query().say(notified("helper"));
    await stopping;
    change.resolve();
    await starting;
    await flush();
    expect(heard.ended("t2")).toEqual([{ type: "turn_ended", turnId: "t2", outcome: "stopped" }]);
    expect(p.query().prompts).toHaveLength(1);
  });

  it("#4312: in a resumed session, stops every task Claude Code lists or starts outside a turn", async () => {
    const p = program();
    const { session } = await open(p, { resumeSessionId: "old" });
    // Claude Code brings back a helper of the stored conversation, and lists a command it runs.
    p.query().say(started("resumed-helper", "local_agent"));
    p.query().say(
      listed([
        ["resumed-helper", "local_agent"],
        ["old-command", "local_bash"],
      ]),
    );
    await flush();
    const uuid = await begin(p, session, "t1");
    const stopping = session.interruptTurn();
    await flush();
    expect(p.query().stopped).toEqual(["resumed-helper", "old-command"]);
    p.query().say(result(uuid, true));
    p.query().say(listed([]));
    await stopping;
  });

  it("#4312: the engine closing the session during the wait ends the turn once, and the wait then does nothing", async () => {
    const p = program();
    const { session, heard } = await open(p);
    const uuid = await begin(p, session, "t1");
    p.query().say(started("helper", "local_agent"));
    await flush();
    const stopping = session.interruptTurn();
    await flush();
    p.query().say(result(uuid, true));
    await flush();
    await session.close();
    await stopping;
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "stopped" }]);
    expect(p.query().closed).toBe(true);
    p.clock.pass(STOP_TASKS_WAIT_MS);
    await flush();
    expect(heard.ended("t1")).toHaveLength(1);
    expect(heard.closed()).toHaveLength(1);
  });

  it("#4312: what a helper asks while the Stop waits for it is declined, with no card then or on the next run", async () => {
    const p = program();
    const { session, heard } = await open(p, { permissionMode: "ask" });
    const uuid = await begin(p, session, "t1");
    p.query().say(started("helper", "local_agent"));
    await flush();
    const stopping = session.interruptTurn();
    await flush();
    p.query().say(result(uuid, true));
    const signal = new AbortController().signal;
    const asked = p.query().options.canUseTool!("Bash", { command: "rm -rf build" }, {
      signal,
      toolUseID: "toolu_late",
    } as Parameters<NonNullable<Options["canUseTool"]>>[2]);
    expect(await asked).toMatchObject({ behavior: "deny" });
    expect(heard.ended("t1")).toEqual([]);
    p.query().say(notified("helper"));
    await stopping;
    await finishedRun(p, session, "t2", []);
    expect(heard.events.filter((event) => event.type === "request")).toEqual([]);
  });

  it("#4312: work the turn itself waited on ends with it, also past the wait, and leaves the program open", async () => {
    const p = program();
    const { session, heard } = await open(p);
    await finishedRun(p, session, "t1", [started("server", "local_bash")]);
    const uuid = await begin(p, session, "t2");
    p.query().say(started("build", "local_bash", false));
    p.query().say(started("reader", "local_agent", false));
    await flush();
    const stopping = session.interruptTurn();
    await flush();
    p.clock.pass(STOP_TASKS_WAIT_MS);
    await flush();
    p.query().say(result(uuid, true));
    await stopping;
    await flush();
    expect(heard.ended("t2")).toEqual([{ type: "turn_ended", turnId: "t2", outcome: "stopped" }]);
    expect(p.query().closed).toBe(false);
    expect(heard.closed()).toEqual([]);
  });

  it("#4312: a turn stopped while its model is being changed isn't taken before it has ended", async () => {
    const change = Promise.withResolvers<void>();
    const p = program({ change: change.promise });
    const { session, heard } = await open(p);
    await finishedRun(p, session, "t1", [started("helper", "local_agent")]);
    let returned = false;
    const choice = { model: "other", fast: false };
    const starting = session
      .startTurn({ turnId: "t2", text: "Go", files: [], choice })
      .then(() => (returned = true));
    const stopping = session.interruptTurn();
    change.resolve();
    await flush();
    // The change is done and the earlier helper is not: the turn is still open, so it isn't taken.
    expect(heard.ended("t2")).toEqual([]);
    expect(returned).toBe(false);
    p.query().say(notified("helper"));
    await Promise.all([stopping, starting]);
    expect(heard.ended("t2")).toHaveLength(1);
    expect(p.query().prompts).toHaveLength(1);
  });
});

describe("a session kept to the bot's folder", () => {
  const NO_TURN = "No turn is running.";
  const LIST = [...KEPT_TOOLS];
  const OWN = "mcp__clawtrate__note";
  /** The program's first frame of a turn, with the tools it says it has. */
  const first = (tools: unknown) => ({
    type: "system",
    subtype: "init",
    session_id: SESSION,
    tools,
    mcp_servers: [],
    slash_commands: [],
    skills: [],
  });
  const says = {
    type: "assistant",
    message: { id: "m1", role: "assistant", content: [{ type: "text", text: "Done." }] },
    parent_tool_use_id: null,
    session_id: SESSION,
  };
  /** Such a session, whose program says `frames` before its first turn. */
  const kept = async (p: Program, frames: readonly unknown[] = [first(LIST)], more = {}) => {
    const opened = await open(p, {
      cwd: tempDir("claude-helpers-"),
      permissionMode: "ask",
      asksEveryTime: true,
      ownFolderOnly: true,
      toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "t".repeat(32) },
      ...more,
    });
    for (const frame of frames) p.query().say(frame);
    await flush();
    return opened;
  };
  let calls = 0;
  /** A call as the program makes it, the bot's own or `helper`'s: its hook, then its callback. */
  const call = async (p: Program, tool: string, input: object, helper?: string) => {
    const id = `call_${++calls}`;
    const { canUseTool, hooks } = p.query().options;
    const signal = new AbortController().signal;
    const said = await hooks!.PreToolUse![0]!.hooks[0]!(
      {
        hook_event_name: "PreToolUse",
        session_id: SESSION,
        transcript_path: "/nowhere",
        cwd: p.query().options.cwd!,
        permission_mode: "default",
        tool_name: tool,
        tool_input: input,
        tool_use_id: id,
        ...(helper !== undefined && { agent_id: helper, agent_type: "general-purpose" }),
      },
      id,
      { signal },
    );
    const decision = (said as { hookSpecificOutput?: { permissionDecision?: string } })
      .hookSpecificOutput?.permissionDecision;
    const answer =
      decision === "ask"
        ? canUseTool!(tool, input as Record<string, unknown>, {
            signal,
            toolUseID: id,
            requestId: id,
            ...(helper !== undefined && { agentID: helper }),
          })
        : undefined;
    return { id, said, decision, answer };
  };
  const HELP = { description: "Look", prompt: "Find the menu.", run_in_background: true };
  const page = { url: "https://example.com/menu" };
  /** A helper in the background, and one that it started, each as the program tells of it. */
  const two = async (p: Program) => {
    for (const [id, by] of [
      ["helper", undefined],
      ["nested", "helper"],
    ] as const) {
      const { answer, said } = await call(p, "Agent", HELP, by);
      expect([said, answer]).toEqual([{}, undefined]);
      p.query().say({
        ...started(id, "local_agent"),
        ...(by === undefined ? { spawn_depth: 1 } : { spawn_depth: 2, parent_task_id: by }),
      });
    }
    await flush();
  };
  const cards = (heard: Heard) => heard.events.filter((event) => event.type === "request");
  /** Whatever a helper tries by now is refused, and puts up no card. */
  const refused = async (p: Program, heard: Heard) => {
    const had = cards(heard).length;
    for (const helper of ["helper", "nested"])
      for (const [tool, input] of [
        ["WebFetch", page],
        ["Bash", { command: "git status" }],
        ["Read", { file_path: "notes.md" }],
        ["Agent", HELP],
      ] as const) {
        const { said } = await call(p, tool, input, helper);
        expect(said, `${helper} ${tool}`).toMatchObject({
          hookSpecificOutput: {
            permissionDecision: "deny",
            permissionDecisionReason: NO_TURN,
          },
        });
        // The callback says the same by itself.
        const asked = p.query().options.canUseTool!(tool, input as Record<string, unknown>, {
          signal: new AbortController().signal,
          toolUseID: `late_${++calls}`,
          requestId: "late",
          agentID: helper,
        });
        expect(await asked).toMatchObject({ behavior: "deny", message: NO_TURN });
      }
    expect(cards(heard)).toHaveLength(had);
  };

  /** The turn ended, and the program with it: nothing it tries is taken, and no card is up. */
  const endedFor = async (p: Program, heard: Heard, turnId: string) => {
    expect(heard.ended(turnId)).toEqual([
      { type: "turn_ended", turnId, outcome: "failed", failure: { kind: "other", notKept: true } },
    ]);
    expect(p.query().closed).toBe(true);
    expect(heard.closed()).toHaveLength(1);
    for (const [tool, input] of [
      ["Bash", { command: "git status" }],
      ["Read", { file_path: "notes.md" }],
      ["MadeUpTool", {}],
    ] as const) {
      const { decision } = await call(p, tool, input);
      expect(decision, tool).toBe("deny");
    }
    expect(cards(heard)).toEqual([]);
  };

  it.each([
    { what: "one tool more than its list", frame: first([...LIST, OWN, "NotebookEdit"]) },
    { what: "a tool nobody named yet", frame: first(["MadeUpTool"]) },
    { what: "a tool of another server", frame: first([...LIST, "mcp__mail__send"]) },
    { what: "no list of tools", frame: first(undefined) },
  ])(
    "#4187: a program that starts with $what is ended before a tool runs, on a later turn too",
    async ({ frame }) => {
      const p = program();
      const { session, heard } = await kept(p, []);
      await begin(p, session, "t1");
      p.query().say(frame);
      p.query().say(says);
      await flush();
      await endedFor(p, heard, "t1");
      // Nothing of it is the engine's to take up again.
      const named = heard.events.filter((event) => "agentSessionId" in event);
      expect([...named, ...heard.events.filter(({ type }) => type === "message")]).toEqual([]);

      const later = program();
      const second = await kept(later);
      await finishedRun(later, second.session, "t1", [first(LIST), says]);
      expect(second.heard.ended("t1")).toMatchObject([{ outcome: "finished" }]);
      await begin(later, second.session, "t2");
      later.query().say(frame);
      await flush();
      await endedFor(later, second.heard, "t2");
    },
  );

  it("#4187: a program that answers before it said what it has is ended before a tool runs", async () => {
    const p = program();
    const { session, heard } = await kept(p, []);
    await begin(p, session, "t1");
    p.query().say(says);
    p.query().say(first(LIST));
    await flush();
    await endedFor(p, heard, "t1");
    expect(heard.events.filter(({ type }) => type === "message")).toEqual([]);
  });

  it.each([
    { what: "its whole list and the engine's own", tools: [...LIST, OWN] },
    { what: "fewer", tools: ["Read", "Task"] },
    { what: "none", tools: [] },
  ])(
    "#4187: a program that starts with $what does its work, and the engine hears of it as ever",
    async ({ tools }) => {
      const p = program();
      const { session, heard } = await kept(p, []);
      await begin(p, session, "t1");
      p.query().say(first(tools));
      await flush();
      expect((await call(p, "Bash", { command: "git status" })).decision).toBe("ask");
      p.query().say(result(p.query().prompts[0]!.uuid!));
      await flush();
      expect(heard.ended("t1")).toMatchObject([{ outcome: "finished" }]);
      expect(p.query().closed).toBe(false);
      expect(heard.events).toContainEqual(
        expect.objectContaining({ type: "session", agentSessionId: SESSION }),
      );
      const said = heard.events.filter(({ type }) => type === "tools");
      expect(said).toEqual([{ type: "tools", tools: tools.filter((tool) => tool !== OWN) }]);
      await session.close();
    },
  );

  it("#4187: a session that asks every time but isn't kept to the bot's folder may start with any tool", async () => {
    const p = program();
    const { session, heard } = await kept(p, [], { ownFolderOnly: undefined });
    await finishedRun(p, session, "t1", [says, first([...LIST, "MadeUpTool", "mcp__mail__send"])]);
    expect(heard.ended("t1")).toMatchObject([{ outcome: "finished" }]);
    expect(p.query().closed).toBe(false);
    await session.close();
  });

  it("#4320: a helper's card and ticket name the call shown that waits for it, also from a helper it started, and none in the background", async () => {
    const p = program();
    const made: (string | undefined)[] = [];
    const ticket = (_turn: string, _item: string, within?: string) => `t${made.push(within)}`;
    const toolServer = { url: "http://127.0.0.1:1/mcp", bearerToken: "t".repeat(32), ticket };
    const { session, heard } = await open(p, {
      permissionMode: "ask",
      asksEveryTime: true,
      toolServer,
    });
    await begin(p, session, "t1");
    const start = (id: string, by?: string, background = false) =>
      p.query().say({
        ...started(id, "local_agent", background),
        ...(by !== undefined && { parent_task_id: by }),
      });
    const calls = [{ type: "tool_use", id: "toolu_one", name: "Agent", input: HELP }];
    const message = { id: "m1", type: "message", role: "assistant", content: calls };
    p.query().say({ type: "assistant", message, parent_tool_use_id: null, session_id: SESSION });
    start("one");
    start("two", "one");
    start("three", "two");
    start("aside", "one", true);
    await flush();
    const waits = { one: "toolu_one", two: "toolu_one", three: "toolu_one", aside: undefined };
    const { canUseTool, hooks } = p.query().options;
    const { signal } = new AbortController();
    for (const by of [undefined, ...Object.keys(waits)]) {
      const id = `web_${by}`;
      const more = {
        signal,
        toolUseID: id,
        requestId: id,
        ...(by !== undefined && { agentID: by }),
      };
      void canUseTool!("WebFetch", page, more);
      await flush();
      const within = by === undefined ? undefined : waits[by as keyof typeof waits];
      expect((cards(heard).at(-1) as { within?: string }).within, by).toBe(within);
      const own = hooks!.PreToolUse!.find(({ matcher }) => matcher?.startsWith("^mcp__"))!;
      const asked = { hook_event_name: "PreToolUse", tool_name: "mcp__clawtrate__ask_question" };
      const input = { ...asked, tool_input: {}, tool_use_id: "toolu_q", agent_id: by };
      await own.hooks[0]!(input as never, "toolu_q", { signal });
      expect(made.at(-1), by).toBe(within);
    }
    expect(cards(heard)).toHaveLength(5);
    expect(made).toHaveLength(5);
  });

  it("#4187: a Stop ends a helper and the one it started, closes the card of one, and nothing either tries after it is taken", async () => {
    const p = program();
    const { session, heard } = await kept(p);
    const uuid = await begin(p, session, "t1");
    await two(p);
    const asked = await call(p, "WebFetch", page, "nested");
    expect(cards(heard)).toMatchObject([{ id: asked.id, turnId: "t1", status: "open" }]);
    const stopping = session.interruptTurn();
    await flush();
    expect(p.query().stopped).toEqual(["helper", "nested"]);
    await refused(p, heard);
    p.query().say(result(uuid, true));
    p.query().say(notified("nested"));
    p.query().say(notified("helper"));
    await stopping;
    expect(cards(heard).at(-1)).toMatchObject({ id: asked.id, status: "dismissed" });
    expect(await asked.answer).toMatchObject({ behavior: "deny" });
    expect(heard.ended("t1")).toMatchObject([{ outcome: "stopped" }]);
    await refused(p, heard);
    await begin(p, session, "t2");
    await refused(p, heard);
  });

  it("#4187: nothing a helper tries once it is said to have ended is taken, on its own turn either", async () => {
    const p = program();
    const { session, heard } = await kept(p);
    await begin(p, session, "t1");
    await two(p);
    const asked = await call(p, "WebFetch", page, "nested");
    p.query().say(notified("nested"));
    p.query().say(notified("helper"));
    await flush();
    await session.respond({ requestId: asked.id, answer: { optionId: "allow_once" } });
    expect(await asked.answer).toMatchObject({ behavior: "deny" });
    await refused(p, heard);
    expect((await call(p, "WebFetch", page)).decision).toBe("ask");
    await session.close();
  });

  it("#4187: a helper left in the background ends with its turn, and nothing it tries is taken then or on the next", async () => {
    const p = program();
    const { session, heard } = await kept(p);
    const uuid = await begin(p, session, "t1");
    await two(p);
    const asked = await call(p, "WebFetch", page, "helper");
    p.query().say(result(uuid));
    await flush();
    expect(heard.ended("t1")).toMatchObject([{ outcome: "finished" }]);
    expect(p.query().stopped).toEqual(["helper", "nested"]);
    expect(cards(heard).at(-1)).toMatchObject({ id: asked.id, status: "dismissed" });
    expect(await asked.answer).toMatchObject({ behavior: "deny" });
    await refused(p, heard);
    await begin(p, session, "t2");
    await refused(p, heard);
    // One of this turn asks as ever, and so does the bot.
    p.query().say(started("newer", "local_agent"));
    await flush();
    for (const by of ["newer", undefined])
      expect((await call(p, "WebFetch", page, by)).decision).toBe("ask");
    expect(cards(heard).slice(-2)).toMatchObject([
      { turnId: "t2", status: "open" },
      { turnId: "t2", status: "open" },
    ]);
    await session.close();
  });

  it("#4187: a helper that starts while no turn runs is ended, and nothing it tries on the next is taken", async () => {
    const p = program();
    const { session, heard } = await kept(p);
    await finishedRun(p, session, "t1", []);
    p.query().say(started("helper", "local_agent"));
    p.query().say(started("nested", "local_agent"));
    await flush();
    expect(p.query().stopped).toEqual(["helper", "nested"]);
    await begin(p, session, "t2");
    await refused(p, heard);
  });

  it("#4187: a command allowed in the background goes on after its turn, and an ordinary session's helper does too", async () => {
    const p = program();
    const { session } = await kept(p);
    await finishedRun(p, session, "t1", [started("server", "local_bash")]);
    expect(p.query().stopped).toEqual([]);
    const ordinary = program();
    const other = await open(ordinary, { permissionMode: "ask" });
    await finishedRun(ordinary, other.session, "t1", [started("helper", "local_agent")]);
    expect(ordinary.query().stopped).toEqual([]);
  });
});
