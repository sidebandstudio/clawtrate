// A resumed Claude Code session reporting an unfinished background task (#5817): the task notice
// and its untagged empty zero-turn result arrive ahead of the pending prompt's own turn and must
// leave the pending prompt open, while older Claude Codes without IDs and genuine empty
// completions still finish.
import { randomUUID } from "node:crypto";
import type {
  Options,
  SDKMessage,
  SDKResultMessage,
  SDKTaskNotificationMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  ClaudeAdapter,
  type AgentEvent,
  type AgentSession,
  type OpenSessionInput,
} from "../../src/index.ts";
import { KEPT_TOOLS } from "../../src/claude/asks.ts";
import type { QueryLike, RunQuery } from "../../src/claude/launch.ts";
import { AsyncQueue } from "../../src/claude/queue.ts";
import { ASKS_EVERY_TIME_FROM } from "../../src/claude/version.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { claude, saysVersion, writeInto } from "./harness.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));
afterAll(() => claude.remove());

const SESSION = "s-resumed";

interface Opened {
  readonly options: Options;
  readonly prompts: SDKUserMessage[];
  interrupts: number;
  closed: boolean;
  say(frame: unknown): void;
}

function program() {
  const queries: Opened[] = [];
  const run: RunQuery = ({ prompt, options }) => {
    const out = new AsyncQueue<SDKMessage>();
    const opened: Opened = {
      options,
      prompts: [],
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
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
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
    startProgram: saysVersion(() => ASKS_EVERY_TIME_FROM),
    managedToolServersPath: "/nowhere/managed-mcp.json",
  });
  return { adapter, queries, query: () => queries.at(-1)! };
}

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
  messages(turnId: string) {
    return this.events.filter(
      (event): event is Extract<AgentEvent, { type: "message" }> =>
        event.type === "message" && event.turnId === turnId && !event.streaming,
    );
  }
}

async function open(
  p: ReturnType<typeof program>,
  more: Omit<Partial<OpenSessionInput>, "resumeSessionId"> & {
    resumeSessionId?: string | undefined;
  } = {},
) {
  const { resumeSessionId, ...rest } = { resumeSessionId: SESSION, ...more };
  const session = await p.adapter.openSession({
    cwd: "/tmp",
    instructions: "",
    env: { PATH: claude.dir },
    ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
    ...rest,
  });
  return { session, heard: new Heard(session) };
}

const initFrame = (tools: readonly string[] = []) => ({
  type: "system",
  subtype: "init",
  session_id: SESSION,
  tools: [...tools],
  mcp_servers: [],
  slash_commands: [],
  skills: [],
  uuid: randomUUID(),
});

const lifecycle = (state: "queued" | "started", commandUuid: string) => ({
  type: "command_lifecycle",
  state,
  command_uuid: commandUuid,
  uuid: randomUUID(),
  session_id: SESSION,
});

const taskNotice = (
  id: string,
  extra: Partial<SDKTaskNotificationMessage> = {},
): SDKTaskNotificationMessage =>
  ({
    type: "system",
    subtype: "task_notification",
    task_id: id,
    status: "stopped",
    reason: "unfinished_at_resume",
    output_file: "",
    summary: `Background command "${id}" stopped`,
    uuid: randomUUID(),
    session_id: SESSION,
    ...extra,
  }) as unknown as SDKTaskNotificationMessage;

const assistantText = (
  text: string,
  uuids?: readonly string[],
  id = `msg_${randomUUID().slice(0, 8)}`,
) => ({
  type: "assistant",
  message: {
    id,
    type: "message",
    role: "assistant",
    model: "claude-sonnet-4-6",
    content: [{ type: "text", text }],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 2 },
  },
  parent_tool_use_id: null,
  session_id: SESSION,
  uuid: randomUUID(),
  ...(uuids !== undefined && { user_message_uuid: uuids.at(-1), user_message_uuids: [...uuids] }),
});

const successResult = (
  overrides: Partial<Extract<SDKResultMessage, { subtype: "success" }>> = {},
): SDKResultMessage =>
  ({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 10,
    duration_api_ms: 0,
    num_turns: 1,
    result: "ok",
    stop_reason: "end_turn",
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
    uuid: randomUUID(),
    session_id: SESSION,
    ...overrides,
  }) as unknown as SDKResultMessage;

const emptyZeroTurnResult = (
  overrides: Partial<Extract<SDKResultMessage, { subtype: "success" }>> = {},
) =>
  successResult({
    num_turns: 0,
    result: "",
    stop_reason: null,
    ...overrides,
  });

describe("resumed Claude Code sessions with unfinished background tasks (#5817)", () => {
  it("#5817: keeps the pending prompt open past an unfinished background task's empty zero-turn result until its own answer arrives", async () => {
    const p = program();
    const { session, heard } = await open(p);
    await session.startTurn({ turnId: "t1", text: "What failed?", files: [] });
    await flush();
    const uuid = p.query().prompts[0]!.uuid!;

    p.query().say(initFrame());
    p.query().say(taskNotice("bg-shell-1"));
    p.query().say(emptyZeroTurnResult());
    await flush();

    // The untagged empty result belonged to the stopped background task, not to `t1`.
    expect(heard.ended("t1")).toEqual([]);
    expect(heard.events.filter((event) => event.type === "usage")).toEqual([]);

    p.query().say(lifecycle("started", uuid));
    p.query().say(assistantText("The migration step exited with code 1.", [uuid]));
    p.query().say(
      successResult({
        result: "The migration step exited with code 1.",
        user_message_uuid: uuid,
        user_message_uuids: [uuid],
      }),
    );
    await flush();

    expect(heard.messages("t1").map((m) => m.text)).toEqual([
      "The migration step exited with code 1.",
    ]);
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "finished" }]);
    await session.close();
  });

  it("#5817: ignores multiple unfinished background task results and notices arriving before startTurn", async () => {
    const p = program();
    const { session, heard } = await open(p);

    // One notice arrives before `startTurn`, another right after, then both emit empty results.
    p.query().say(taskNotice("bg-1"));
    await flush();
    await session.startTurn({ turnId: "t1", text: "Status?", files: [] });
    await flush();
    const uuid = p.query().prompts[0]!.uuid!;

    p.query().say(initFrame());
    p.query().say(taskNotice("bg-2"));
    p.query().say(emptyZeroTurnResult());
    p.query().say(emptyZeroTurnResult());
    await flush();
    expect(heard.ended("t1")).toEqual([]);

    p.query().say(lifecycle("started", uuid));
    p.query().say(assistantText("All clear.", [uuid]));
    p.query().say(
      successResult({ result: "All clear.", user_message_uuid: uuid, user_message_uuids: [uuid] }),
    );
    await flush();

    expect(heard.messages("t1").map((m) => m.text)).toEqual(["All clear."]);
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "finished" }]);
    await session.close();
  });

  it("#5817: keeps a steered follow-up open past the empty result and persists the folded reply once, then runs a later turn", async () => {
    const p = program();
    const { session, heard } = await open(p);
    await session.startTurn({ turnId: "t1", text: "Check tests", files: [] });
    await writeInto(session, { text: "And summarize failures" });
    await flush();
    const [first, steer] = p.query().prompts.map((m) => m.uuid!);

    p.query().say(initFrame());
    p.query().say(taskNotice("bg-shell-1"));
    p.query().say(emptyZeroTurnResult());
    await flush();
    expect(heard.ended("t1")).toEqual([]);

    p.query().say(lifecycle("started", first!));
    p.query().say(assistantText("Two tests failed: auth and billing.", [first!, steer!]));
    p.query().say(
      successResult({
        result: "Two tests failed: auth and billing.",
        user_message_uuid: steer!,
        user_message_uuids: [first!, steer!],
      }),
    );
    await flush();

    expect(heard.messages("t1").map((m) => m.text)).toEqual([
      "Two tests failed: auth and billing.",
    ]);
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "finished" }]);

    // A later turn on the same session runs and finishes normally.
    await session.startTurn({ turnId: "t2", text: "Fix auth first", files: [] });
    await flush();
    const next = p.query().prompts[2]!.uuid!;
    p.query().say(lifecycle("started", next));
    p.query().say(assistantText("Fixed auth.", [next]));
    p.query().say(
      successResult({ result: "Fixed auth.", user_message_uuid: next, user_message_uuids: [next] }),
    );
    await flush();

    expect(heard.messages("t2").map((m) => m.text)).toEqual(["Fixed auth."]);
    expect(heard.ended("t2")).toEqual([{ type: "turn_ended", turnId: "t2", outcome: "finished" }]);
    await session.close();
  });

  it("#5817: ignores unstamped results while the prompt is queued, when queued_turn_count > 0, or on a task-notification origin", async () => {
    // 1. Prompt reported as queued: unstamped assistant and result before `started` are ignored.
    const p1 = program();
    const r1 = await open(p1);
    await r1.session.startTurn({ turnId: "t1", text: "Hi", files: [] });
    await flush();
    const u1 = p1.query().prompts[0]!.uuid!;
    p1.query().say(lifecycle("queued", u1));
    p1.query().say(assistantText("Unrelated background note"));
    p1.query().say(successResult({ result: "Unrelated background note" }));
    await flush();
    expect(r1.heard.ended("t1")).toEqual([]);
    expect(r1.heard.messages("t1")).toEqual([]);
    p1.query().say(lifecycle("started", u1));
    p1.query().say(assistantText("Hello!", [u1]));
    p1.query().say(
      successResult({ result: "Hello!", user_message_uuid: u1, user_message_uuids: [u1] }),
    );
    await flush();
    expect(r1.heard.messages("t1").map((m) => m.text)).toEqual(["Hello!"]);
    expect(r1.heard.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
    await r1.session.close();

    // 2. Unstamped success with queued_turn_count > 0 before the turn starts.
    const p2 = program();
    const r2 = await open(p2);
    await r2.session.startTurn({ turnId: "t1", text: "Hi", files: [] });
    await flush();
    const u2 = p2.query().prompts[0]!.uuid!;
    p2.query().say(emptyZeroTurnResult({ queued_turn_count: 1 }));
    await flush();
    expect(r2.heard.ended("t1")).toEqual([]);
    p2.query().say(assistantText("Real reply", [u2]));
    p2.query().say(
      successResult({
        result: "Real reply",
        queued_turn_count: 0,
        user_message_uuid: u2,
        user_message_uuids: [u2],
      }),
    );
    await flush();
    expect(r2.heard.messages("t1").map((m) => m.text)).toEqual(["Real reply"]);
    expect(r2.heard.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
    await r2.session.close();

    // 3. Unstamped result with task-notification origin.
    const p3 = program();
    const r3 = await open(p3);
    await r3.session.startTurn({ turnId: "t1", text: "Hi", files: [] });
    await flush();
    const u3 = p3.query().prompts[0]!.uuid!;
    p3.query().say(
      successResult({
        num_turns: 0,
        result: "",
        origin: { kind: "task-notification" },
      }),
    );
    await flush();
    expect(r3.heard.ended("t1")).toEqual([]);
    p3.query().say(assistantText("After origin", [u3]));
    p3.query().say(
      successResult({ result: "After origin", user_message_uuid: u3, user_message_uuids: [u3] }),
    );
    await flush();
    expect(r3.heard.messages("t1").map((m) => m.text)).toEqual(["After origin"]);
    expect(r3.heard.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
    await r3.session.close();
  });

  it("#5817: a Stop asked before start waits past the background task's empty result to interrupt the real turn", async () => {
    const p = program();
    const { session, heard } = await open(p);
    await session.startTurn({ turnId: "t1", text: "Run long job", files: [] });
    await flush();
    const uuid = p.query().prompts[0]!.uuid!;

    const stopping = session.interruptTurn();
    await flush();
    expect(p.query().interrupts).toBe(0);

    p.query().say(initFrame());
    p.query().say(taskNotice("bg-shell-1"));
    p.query().say(emptyZeroTurnResult());
    await flush();
    expect(p.query().interrupts).toBe(0);
    expect(heard.ended("t1")).toEqual([]);

    p.query().say(lifecycle("started", uuid));
    await flush();
    expect(p.query().interrupts).toBe(1);

    p.query().say({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      duration_ms: 5,
      duration_api_ms: 0,
      num_turns: 1,
      stop_reason: null,
      total_cost_usd: 0,
      usage: {},
      modelUsage: {},
      permission_denials: [],
      errors: [],
      user_message_uuid: uuid,
      user_message_uuids: [uuid],
      uuid: randomUUID(),
      session_id: SESSION,
    });
    await stopping;
    expect(heard.ended("t1")).toEqual([{ type: "turn_ended", turnId: "t1", outcome: "stopped" }]);
    await session.close();
  });

  it("#5817: preserves older Claude Codes that omit message IDs and genuine empty completions", async () => {
    // 1. Older client omitting all IDs, genuine empty completion after a model turn (num_turns: 1).
    const p1 = program();
    const r1 = await open(p1, { resumeSessionId: undefined });
    expect(p1.query().options.resume).toBeUndefined();
    await r1.session.startTurn({ turnId: "t1", text: "Do nothing", files: [] });
    await flush();
    p1.query().say(initFrame());
    p1.query().say(successResult({ num_turns: 1, result: "" }));
    await flush();
    expect(r1.heard.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
    await r1.session.close();

    // 2. Older client omitting all IDs, genuine empty zero-turn completion with no task notice.
    const p2 = program();
    const r2 = await open(p2, { resumeSessionId: undefined });
    expect(p2.query().options.resume).toBeUndefined();
    await r2.session.startTurn({ turnId: "t1", text: "Empty", files: [] });
    await flush();
    p2.query().say(initFrame());
    p2.query().say(emptyZeroTurnResult());
    await flush();
    expect(r2.heard.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
    await r2.session.close();

    // 3. Modern client genuine empty zero-turn completion (with IDs), even after a task notice.
    const p3 = program();
    const r3 = await open(p3);
    await r3.session.startTurn({ turnId: "t1", text: "Empty", files: [] });
    await flush();
    const u3 = p3.query().prompts[0]!.uuid!;
    p3.query().say(initFrame());
    p3.query().say(taskNotice("bg-no-spurious"));
    p3.query().say(emptyZeroTurnResult({ user_message_uuid: u3, user_message_uuids: [u3] }));
    await flush();
    expect(r3.heard.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
    await r3.session.close();

    // 4. Older client with task notice + spurious empty result, then unstamped real answer.
    const p4 = program();
    const r4 = await open(p4);
    await r4.session.startTurn({ turnId: "t1", text: "Report", files: [] });
    await flush();
    p4.query().say(initFrame());
    p4.query().say(taskNotice("bg-older"));
    p4.query().say(emptyZeroTurnResult());
    await flush();
    expect(r4.heard.ended("t1")).toEqual([]);
    p4.query().say(assistantText("Older client answer."));
    p4.query().say(successResult({ result: "Older client answer." }));
    await flush();
    expect(r4.heard.messages("t1").map((m) => m.text)).toEqual(["Older client answer."]);
    expect(r4.heard.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
    await r4.session.close();

    // 5. Resumed ownFolderOnly session receiving task notice + empty result before system/init.
    const p5 = program();
    const r5 = await open(p5, {
      cwd: tempDir("claude-resumed-kept-"),
      permissionMode: "ask",
      asksEveryTime: true,
      ownFolderOnly: true,
    });
    await r5.session.startTurn({ turnId: "t1", text: "Check", files: [] });
    await flush();
    const u5 = p5.query().prompts[0]!.uuid!;
    p5.query().say(taskNotice("bg-before-init"));
    p5.query().say(emptyZeroTurnResult());
    await flush();
    expect(r5.heard.ended("t1")).toEqual([]);
    expect(p5.query().closed).toBe(false);
    p5.query().say(initFrame([...KEPT_TOOLS]));
    p5.query().say(lifecycle("started", u5));
    p5.query().say(assistantText("Kept answer.", [u5]));
    p5.query().say(
      successResult({ result: "Kept answer.", user_message_uuid: u5, user_message_uuids: [u5] }),
    );
    await flush();
    expect(r5.heard.messages("t1").map((m) => m.text)).toEqual(["Kept answer."]);
    expect(r5.heard.ended("t1")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
    await r5.session.close();
  });
});
