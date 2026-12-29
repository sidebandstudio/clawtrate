// Resuming a Claude Code conversation with an unfinished background task (#5817) through the
// engine's runner and the real Claude Code adapter.
import { randomUUID } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ClaudeAdapter, type ClaudeAdapterOptions, type StartProgram } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live, type EngineRecord } from "../src/index.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

type RunQuery = NonNullable<ClaudeAdapterOptions["run"]>;
type Query = ReturnType<RunQuery>;
type Frame = Record<string, unknown>;

function frames() {
  const items: Frame[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  return {
    push(frame: Frame) {
      items.push(frame);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (items.length > 0) yield items.shift()!;
        else if (ended) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}

interface Opened {
  readonly resume: string | undefined;
  readonly prompts: { uuid: string }[];
  say(frame: Frame): void;
  end(): void;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

const until = (check: () => boolean) =>
  vi.waitFor(() => expect(check()).toBe(true), { timeout: 30_000, interval: 5 });

function harness() {
  const queries: Opened[] = [];
  const run: RunQuery = ({ prompt, options }) => {
    const out = frames();
    const opened: Opened = {
      resume: options.resume,
      prompts: [],
      say: (frame) => out.push({ session_id: "claude-conv-1", uuid: randomUUID(), ...frame }),
      end: () => out.end(),
    };
    queries.push(opened);
    void (async () => {
      for await (const message of prompt) opened.prompts.push({ uuid: message.uuid! });
    })();
    return {
      [Symbol.asyncIterator]: () => out[Symbol.asyncIterator](),
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      close: () => out.end(),
    } as unknown as Query;
  };
  const binDir = tempDir("resumed-bg-claude-");
  writeFileSync(join(binDir, "claude"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(binDir, "claude"), 0o755);
  const startProgram: StartProgram = () => ({
    ended: Promise.resolve({ code: 1, stdout: "", stderr: "" }),
    stop() {},
  });
  const botFolder = tempDir("resumed-bg-bot-");
  const dbPath = recordPath();
  const clock = manualClock();
  clock.advance(10_000);

  const boot = () => {
    const adapter = new ClaudeAdapter({ run, startProgram, newUuid: randomUUID });
    const record: EngineRecord = testRecord(dbPath, { newId: randomUUID });
    const runner = createTurnRunner({
      record,
      agents: new Map([["claude", adapter]]),
      resolveBot: async () => ({ folder: botFolder, agent: "claude", instructions: "" }),
      live: new Live(),
      clock,
      env: { PATH: binDir },
    });
    record.startWorker({ handlers: runner.handlers, now: clock.now });
    return {
      record,
      runner,
      close: async () => {
        await runner.close();
        record.close();
      },
    };
  };

  return { queries, clock, boot, query: () => queries.at(-1)! };
}

describe("engine record with a resumed Claude Code unfinished background task (#5817)", () => {
  it("#5817: keeps the resumed turn open past the unfinished task's empty result and persists the real reply once, including after a follow-up", async () => {
    const h = harness();
    let live = h.boot();
    onTestFinished(() => live.close());

    const taskId = taskIdOf(
      live.record.commit({
        id: randomUUID(),
        kind: "task.create",
        payload: { botId: "bot-1" },
        at: 1,
      }),
    );

    const send = (text: string) => {
      const done = live.record.commit({
        id: randomUUID(),
        kind: "message.send",
        payload: { taskId, text },
        at: h.clock.now(),
      });
      expect(done.receipt.status, done.receipt.error ?? undefined).toBe("accepted");
    };

    // First turn establishes the Claude conversation id and finishes cleanly.
    send("Start background work");
    await until(() => h.queries.length === 1 && h.query().prompts.length === 1);
    const first = h.query().prompts[0]!.uuid;
    h.query().say({
      type: "system",
      subtype: "init",
      tools: [],
      mcp_servers: [],
      slash_commands: [],
      skills: [],
    });
    h.query().say({ type: "command_lifecycle", state: "started", command_uuid: first });
    h.query().say({
      type: "assistant",
      message: {
        id: "msg-1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "Started." }],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 2 },
      },
      parent_tool_use_id: null,
      user_message_uuid: first,
      user_message_uuids: [first],
    });
    h.query().say({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 10,
      duration_api_ms: 5,
      num_turns: 1,
      result: "Started.",
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: {},
      modelUsage: {},
      permission_denials: [],
      user_message_uuid: first,
      user_message_uuids: [first],
    });
    await until(() => live.record.snapshot(taskId).turns[0]?.status === "finished");

    // Restart the engine so the next message resumes the stored Claude conversation.
    await live.close();
    live = h.boot();

    send("How did it go?");
    await until(() => h.queries.length === 2 && h.query().prompts.length === 1);
    expect(h.query().resume).toBe("claude-conv-1");
    const resumedFirst = h.query().prompts[0]!.uuid;

    // Claude Code reports the unfinished background command, then emits an untagged empty result.
    h.query().say({
      type: "system",
      subtype: "init",
      tools: [],
      mcp_servers: [],
      slash_commands: [],
      skills: [],
    });
    h.query().say({
      type: "system",
      subtype: "task_notification",
      task_id: "bg-1",
      status: "stopped",
      reason: "unfinished_at_resume",
      output_file: "",
      summary: "Background command stopped",
    });
    h.query().say({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 757,
      duration_api_ms: 0,
      num_turns: 0,
      result: "",
      stop_reason: null,
      total_cost_usd: 0,
      usage: {},
      modelUsage: {},
      permission_denials: [],
    });
    await flush();

    // The turn must still be running, not finished without replying.
    const midSnapshot = live.record.snapshot(taskId);
    expect(midSnapshot.turns).toHaveLength(2);
    expect(midSnapshot.turns[1]?.status).toBe("running");

    // A follow-up sent while still waiting steers the open turn and is folded into its real answer.
    send("Include the exit code");
    await until(() => h.query().prompts.length === 2);
    const steer = h.query().prompts[1]!.uuid;

    h.query().say({ type: "command_lifecycle", state: "started", command_uuid: resumedFirst });
    h.query().say({
      type: "assistant",
      message: {
        id: "msg-2",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "It stopped with exit code 143." }],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 4 },
      },
      parent_tool_use_id: null,
      user_message_uuid: steer,
      user_message_uuids: [resumedFirst, steer],
    });
    h.query().say({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 10_210,
      duration_api_ms: 5000,
      num_turns: 1,
      result: "It stopped with exit code 143.",
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: {},
      modelUsage: {},
      permission_denials: [],
      user_message_uuid: steer,
      user_message_uuids: [resumedFirst, steer],
    });
    await until(() => live.record.snapshot(taskId).turns[1]?.status === "finished");

    const afterResumed = live.record.snapshot(taskId);
    const botReplies = afterResumed.messages
      .filter((message) => message.role === "bot")
      .map((message) => message.text);
    expect(botReplies).toEqual(["Started.", "It stopped with exit code 143."]);

    // A follow-up turn after that continues cleanly on the live session.
    send("Thanks, run it again");
    await until(() => h.query().prompts.length === 3);
    const third = h.query().prompts[2]!.uuid;
    h.query().say({ type: "command_lifecycle", state: "started", command_uuid: third });
    h.query().say({
      type: "assistant",
      message: {
        id: "msg-3",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: "Running again." }],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 3 },
      },
      parent_tool_use_id: null,
      user_message_uuid: third,
      user_message_uuids: [third],
    });
    h.query().say({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 500,
      duration_api_ms: 300,
      num_turns: 1,
      result: "Running again.",
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: {},
      modelUsage: {},
      permission_denials: [],
      user_message_uuid: third,
      user_message_uuids: [third],
    });
    await until(() => live.record.snapshot(taskId).turns[2]?.status === "finished");

    const finalReplies = live.record
      .snapshot(taskId)
      .messages.filter((message) => message.role === "bot")
      .map((message) => message.text);
    expect(finalReplies).toEqual(["Started.", "It stopped with exit code 143.", "Running again."]);
  });
});
