import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import type { AgentEvent, WorkItemEvent } from "../src/index.ts";
import { Translator } from "../src/claude/events.ts";
import { notificationEffect } from "../src/codex/notifications.ts";
import { Secrets } from "../src/codex/scrub.ts";
import { newTurn } from "../src/codex/turn.ts";
import { STARTED_TASK_ADDRESS, TOOL_SERVER_NAME } from "../src/engine-tools.ts";

const link = (taskId: string) => ({
  type: "resource_link",
  uri: `${STARTED_TASK_ADDRESS}${taskId}`,
  name: "Started task",
});

const items = (events: readonly AgentEvent[]) =>
  events.filter((event): event is WorkItemEvent => event.type === "work_item");

const ended = (events: readonly AgentEvent[]) =>
  items(events)
    .filter((item) => item.status !== "running")
    .map((item) => [item.id, item.status, item.startedTaskId]);

describe("a call that started a task, as Claude Code reports it", () => {
  const calls = (...uses: (readonly [string, string])[]): SDKMessage =>
    ({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        id: "msg_1",
        content: uses.map(([id, name]) => ({ type: "tool_use", id, name, input: {} })),
      },
    }) as unknown as SDKMessage;
  const result = (id: string, output: unknown, isError = false): SDKMessage =>
    ({
      type: "user",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: "Done.", is_error: isError }],
      },
      tool_use_result: output,
    }) as unknown as SDKMessage;
  const own = (tool: string) => `mcp__${TOOL_SERVER_NAME}__${tool}`;

  it("names each call's own task on its own item, whatever order the results come in", () => {
    const translator = new Translator(new Secrets([]), TOOL_SERVER_NAME);
    const events = [
      calls(
        ["toolu_a", own("message_bot")],
        ["toolu_b", own("message_bot")],
        ["toolu_c", own("start_task")],
        ["toolu_d", own("message_bot")],
        ["toolu_e", "mcp__other__message_bot"],
        ["toolu_f", `mcp__${TOOL_SERVER_NAME}__evil__start_task`],
      ),
      // The second send's result comes first; the first waited for its reply.
      result("toolu_b", {
        content: [{ type: "text", text: "Started." }],
        resourceLinks: [link("task-b")],
      }),
      result("toolu_a", {
        content: [{ type: "text", text: "Hi." }],
        resourceLinks: [link("task-a")],
      }),
      result("toolu_c", [{ type: "text", text: "Started." }, link("task-c")]),
      // Refused: no task, and a failed item.
      result("toolu_d", "No bot is named Zed.", true),
      // Another server can say anything; it names nothing.
      result("toolu_e", { content: [link("task-e")] }),
      // A server whose name only starts as the engine's does is another server.
      result("toolu_f", { content: [], resourceLinks: [link("task-f")] }),
    ].flatMap((message) => translator.events(message, "turn-1"));
    expect(ended(events)).toEqual([
      ["toolu_b", "completed", "task-b"],
      ["toolu_a", "completed", "task-a"],
      ["toolu_c", "completed", "task-c"],
      ["toolu_d", "failed", undefined],
      ["toolu_e", "completed", undefined],
      ["toolu_f", "completed", undefined],
    ]);
    // A running call names nothing yet.
    expect(items(events).filter((item) => item.status === "running")).toHaveLength(6);
    expect(items(events).some((item) => item.status === "running" && item.startedTaskId)).toBe(
      false,
    );
  });

  it("names nothing without the engine's server, or for a result with two such links", () => {
    const without = new Translator(new Secrets([]));
    const twice = new Translator(new Secrets([]), TOOL_SERVER_NAME);
    const run = (translator: Translator, links: unknown[]) =>
      [
        calls(["toolu_a", own("start_task")]),
        result("toolu_a", { content: [], resourceLinks: links }),
      ].flatMap((message) => translator.events(message, "turn-1"));
    expect(ended(run(without, [link("task-a")]))).toEqual([["toolu_a", "completed", undefined]]);
    expect(ended(run(twice, [link("task-a"), link("task-b")]))).toEqual([
      ["toolu_a", "completed", undefined],
    ]);
  });
});

describe("a call that started a task, as Codex reports it", () => {
  const call = (
    id: string,
    server: string,
    status: string,
    result: unknown = null,
  ): Record<string, unknown> => ({
    type: "mcpToolCall",
    id,
    server,
    tool: "message_bot",
    status,
    arguments: {},
    result,
    error: null,
  });

  it("names each call's own task on its own item, whatever order they complete in", () => {
    const turn = newTurn("turn-1");
    turn.learn("codex-turn");
    const at = {
      threadId: "thread-1",
      turn,
      endedTurns: new Set<string>(),
      hide: (text: string) => text,
      engineServer: TOOL_SERVER_NAME,
    };
    const frame = (method: string, item: Record<string, unknown>) =>
      notificationEffect(method, { threadId: "thread-1", turnId: "codex-turn", item }, at)
        ?.events ?? [];
    const done = (taskId: string) => ({
      content: [link(taskId)],
      structuredContent: null,
      _meta: null,
    });
    const events = [
      frame("item/started", call("call-a", TOOL_SERVER_NAME, "inProgress")),
      frame("item/started", call("call-b", TOOL_SERVER_NAME, "inProgress")),
      frame("item/completed", call("call-b", TOOL_SERVER_NAME, "completed", done("task-b"))),
      frame("item/completed", call("call-a", TOOL_SERVER_NAME, "completed", done("task-a"))),
      // Refused: the tool's error fails the call, and it names nothing.
      frame("item/completed", call("call-c", TOOL_SERVER_NAME, "failed", done("task-c"))),
      frame("item/completed", call("call-d", "other", "completed", done("task-d"))),
    ].flat();
    expect(ended(events)).toEqual([
      ["call-b", "completed", "task-b"],
      ["call-a", "completed", "task-a"],
      ["call-c", "failed", undefined],
      ["call-d", "completed", undefined],
    ]);
  });
});
