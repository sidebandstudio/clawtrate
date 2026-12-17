// How each adapter proves a call of the engine's own tool is the work item it reports: the scripted
// agent sends the engine's ticket in the call's `_meta`; Claude Code puts it in the call's input by
// a hook, and Codex gives back the engine's receipt once the call is done. Both are on
// (`CLAUDE_ENGINE_TICKETS`, `CODEX_ENGINE_RECEIPTS`), as runs of the real programs proved them, and
// each can be turned off for one adapter.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  allowedWithTicket,
  CLAUDE_ENGINE_TICKETS,
  queryOptions,
  ticketHookOutput,
} from "../src/claude/launch.ts";
import { CODEX_ENGINE_RECEIPTS, workItem } from "../src/codex/items.ts";
import type { ThreadItem } from "../src/codex/protocol/v2/ThreadItem.ts";
import { CodexAdapter } from "../src/codex/adapter.ts";
import {
  ENGINE_RECEIPT,
  ENGINE_TICKET,
  ENGINE_TICKET_ARGUMENT,
  proofIn,
} from "../src/engine-tools.ts";
import { ScriptedAgent } from "../src/scripted.ts";
import type { AgentEvent, OpenSessionInput, ToolServer } from "../src/adapter.ts";

describe("the proofs' words", () => {
  it("are read from a `_meta` only as the engine makes them", () => {
    expect(proofIn({ [ENGINE_TICKET]: "abc" }, ENGINE_TICKET)).toBe("abc");
    for (const meta of [
      undefined,
      null,
      "abc",
      {},
      { [ENGINE_TICKET]: 5 },
      { [ENGINE_TICKET]: "" },
    ])
      expect(proofIn(meta, ENGINE_TICKET)).toBeUndefined();
    expect(proofIn({ [ENGINE_TICKET]: "x".repeat(65) }, ENGINE_TICKET)).toBeUndefined();
  });
});

describe("the scripted agent's call of the engine's tool", () => {
  it("sends the ticket the engine made for the step's item, in the call's `_meta` alone", async () => {
    const bodies: Record<string, unknown>[] = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const message = JSON.parse(body) as Record<string, unknown>;
        bodies.push(message);
        if (message.id === undefined) return void response.writeHead(202).end();
        const result =
          message.method === "initialize"
            ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "x" } }
            : { content: [{ type: "text", text: "Read." }] };
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void server.close());
    const asked: [string, string][] = [];
    const toolServer: ToolServer = {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
      bearerToken: "t".repeat(32),
      ticket: (turnId, itemId) => (asked.push([turnId, itemId]), "ticket-1"),
    };
    const agent = new ScriptedAgent({
      turns: [[{ type: "tool", id: "call-1", tool: "read_task", input: { task_id: "x" } }]],
    });
    const session = await agent.openSession({
      cwd: "/tmp",
      instructions: "",
      env: {},
      toolServer,
    } as OpenSessionInput);
    const ended = new Promise<void>((resolve) =>
      session.subscribe((event: AgentEvent) => {
        if (event.type === "turn_ended") resolve();
      }),
    );
    await session.startTurn({ turnId: "turn-1", text: "Go", files: [] });
    await ended;
    await session.close();
    expect(asked).toEqual([["turn-1", "call-1"]]);
    const call = bodies.find((each) => each.method === "tools/call")!;
    expect(call.params).toEqual({
      name: "read_task",
      arguments: { task_id: "x" },
      _meta: { [ENGINE_TICKET]: "ticket-1" },
    });
  });
});

describe("Claude Code's ticket", () => {
  const server: ToolServer = {
    url: "http://127.0.0.1:1/mcp",
    bearerToken: "t".repeat(32),
    ticket: (turnId, itemId) => `${turnId}/${itemId}`,
  };
  const hook = (tool: string): HookInput =>
    ({
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_input: { task_id: "x" },
      tool_use_id: "toolu_1",
    }) as unknown as HookInput;

  it("is on", () => {
    expect(CLAUDE_ENGINE_TICKETS).toBe(true);
  });

  it("goes in the input of a call of the engine's own server only, for the call's own item", () => {
    expect(ticketHookOutput(server, "turn-1", hook("mcp__clawtrate__read_task"))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { task_id: "x", [ENGINE_TICKET_ARGUMENT]: "turn-1/toolu_1" },
      },
    });
    for (const other of ["mcp__other__read_task", "mcp__clawtrate__x__read_task", "Bash"])
      expect(ticketHookOutput(server, "turn-1", hook(other))).toEqual({});
    expect(ticketHookOutput(server, null, hook("mcp__clawtrate__read_task"))).toEqual({});
    const { ticket: _ticket, ...without } = server;
    expect(ticketHookOutput(without, "turn-1", hook("mcp__clawtrate__read_task"))).toEqual({});
  });

  it("stays on a call the person allowed while asking, made then if the hook's input was not the one allowed", () => {
    const allow = (input: Record<string, unknown>) =>
      ({ behavior: "allow", updatedInput: input, toolUseID: "toolu_1" }) as const;
    const engine = "mcp__clawtrate__read_task";
    // The input the hook gave, with its ticket: kept as it is.
    const kept = allow({ task_id: "x", [ENGINE_TICKET_ARGUMENT]: "from-hook" });
    expect(allowedWithTicket(server, "turn-1", engine, "toolu_1", kept)).toBe(kept);
    // The input from before the hook: a ticket for this call's item is made now.
    expect(allowedWithTicket(server, "turn-1", engine, "toolu_1", allow({ task_id: "x" }))).toEqual(
      allow({ task_id: "x", [ENGINE_TICKET_ARGUMENT]: "turn-1/toolu_1" }),
    );
    // A refusal, another server's tool, or no turn: as they were.
    const denied = { behavior: "deny", message: "No.", toolUseID: "toolu_1" } as const;
    expect(allowedWithTicket(server, "turn-1", engine, "toolu_1", denied)).toBe(denied);
    const other = allow({ task_id: "x" });
    expect(allowedWithTicket(server, "turn-1", "mcp__other__read_task", "toolu_1", other)).toBe(
      other,
    );
    expect(allowedWithTicket(server, null, engine, "toolu_1", other)).toBe(other);
  });

  it("has its hook on the engine's tools alone, in every mode, only when given", () => {
    const input = {
      cwd: "/tmp",
      instructions: "",
      env: {},
      toolServer: server,
    } as OpenSessionInput;
    const base = { canUseTool: async () => ({ behavior: "allow" as const }), stderr: () => {} };
    expect(queryOptions(input, "/bin/claude", base).hooks).toBeUndefined();
    const ticketTool = async () => ({});
    const hooks = queryOptions(input, "/bin/claude", { ...base, ticketTool }).hooks;
    expect(hooks).toEqual({ PreToolUse: [{ matcher: "^mcp__clawtrate__", hooks: [ticketTool] }] });
  });
});

describe("Codex's receipt", () => {
  const call = (status: string, server: string, meta: unknown): ThreadItem =>
    ({
      type: "mcpToolCall",
      id: "call-1",
      server,
      tool: "read_task",
      status,
      arguments: {},
      result: { content: [{ type: "text", text: "Read." }], structuredContent: null, _meta: meta },
      error: null,
    }) as unknown as ThreadItem;
  const meta = { [ENGINE_RECEIPT]: "receipt-1" };

  it("is on, and the engine is asked for receipts; off for one adapter, none is read or asked for", () => {
    expect(CODEX_ENGINE_RECEIPTS).toBe(true);
    expect(new CodexAdapter({ version: "0" }).capabilities().engineReceipts).toBe(true);
    const off = new CodexAdapter({ version: "0", engineReceipts: false });
    expect(off.capabilities().engineReceipts).toBeUndefined();
    expect(
      workItem(call("completed", "clawtrate", meta), true, undefined, "clawtrate", false),
    ).not.toHaveProperty("engineReceipt");
  });

  it("gives back the receipt of a done call of the engine's own server only", () => {
    const read = (item: ThreadItem, completed = true) =>
      workItem(item, completed, undefined, "clawtrate", true)?.engineReceipt;
    expect(read(call("completed", "clawtrate", meta))).toBe("receipt-1");
    expect(read(call("failed", "clawtrate", meta))).toBe("receipt-1");
    // Still running: the receipt comes with its end only.
    expect(read(call("inProgress", "clawtrate", meta), false)).toBeUndefined();
    // Another server's call, whatever its result says.
    expect(read(call("completed", "other", meta))).toBeUndefined();
    expect(read(call("completed", "clawtrate", null))).toBeUndefined();
  });
});
