// The scripted agent's `tool` step: a call of one of the engine's tools over the session's tool
// server, as an agent's program makes it, against a stand-in MCP server on a local port.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  ScriptedAgent,
  STARTED_TASK_ADDRESS,
  type AgentEvent,
  type ScriptStep,
  type ToolServer,
} from "../src/index.ts";

const TOKEN = "scripted-tool-token-7d2e9a41c0b3";

interface Seen {
  readonly authorization: string | undefined;
  readonly version: string | undefined;
  readonly body: Record<string, unknown>;
}

/**
 * An MCP server that answers `initialize`, takes the `initialized` notice, and answers each
 * `tools/call` with `answer`'s result; or, with `hold`, never answers a call.
 */
async function toolServer(
  options: {
    answer?: (name: string, args: unknown) => Record<string, unknown>;
    status?: number;
    hold?: boolean;
  } = {},
) {
  const seen: Seen[] = [];
  const closedCalls: Promise<void>[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      seen.push({
        authorization: request.headers.authorization,
        version: request.headers["mcp-protocol-version"] as string | undefined,
        body,
      });
      if (options.status !== undefined) return void response.writeHead(options.status).end();
      if (body.id === undefined) return void response.writeHead(202).end();
      const reply = (result: unknown) =>
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
      if (body.method === "initialize") {
        return reply({
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "clawtrate", version: "test" },
        });
      }
      const params = body.params as { name: string; arguments: unknown };
      if (options.hold) {
        closedCalls.push(new Promise((resolve) => response.once("close", () => resolve())));
        return;
      }
      const answer = options.answer ?? (() => ({ content: [{ type: "text", text: "Done." }] }));
      reply(answer(params.name, params.arguments));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () => new Promise<void>((resolve) => server.close(() => resolve()).closeAllConnections()),
  );
  const { port } = server.address() as AddressInfo;
  const given: ToolServer = { url: `http://127.0.0.1:${port}/mcp`, bearerToken: TOKEN };
  return { given, seen, closedCalls };
}

async function open(turns: ScriptStep[][], server?: ToolServer) {
  const agent = new ScriptedAgent({ turns });
  const session = await agent.openSession({
    cwd: "/nowhere",
    instructions: "",
    env: {},
    ...(server === undefined ? {} : { toolServer: server }),
  });
  const events: AgentEvent[] = [];
  let ended: () => void = () => {};
  const done = new Promise<void>((resolve) => (ended = resolve));
  session.subscribe((event) => {
    events.push(event);
    if (event.type === "turn_ended") ended();
  });
  return { session, events, done };
}

const turn = { turnId: "t1", text: "hand it over", files: [] };
const SEND: ScriptStep = {
  type: "tool",
  id: "call-1",
  tool: "send_file",
  input: { path: "out/report.pdf", caption: "The report" },
};
const item = {
  type: "work_item",
  turnId: "t1",
  id: "call-1",
  kind: "tool_call",
  title: "clawtrate: send_file",
  input: { path: "out/report.pdf", caption: "The report" },
} as const;

describe("the scripted agent's tool step", () => {
  it("#4118: says the last call's result after its words, as an agent says what it found", async () => {
    const server = await toolServer({
      answer: () => ({ content: [{ type: "text", text: "Read back: it is paused." }] }),
    });
    const { session, events, done } = await open(
      [[SEND, { type: "say", pieces: ["Done. "], found: true }]],
      server.given,
    );
    await session.startTurn(turn);
    await done;
    expect(events.findLast((event) => event.type === "message")).toEqual({
      type: "message",
      turnId: "t1",
      id: "t1:message:1",
      text: "Done. Read back: it is paused.",
      streaming: false,
    });
  });

  it("calls the tool over the session's tool server with its token, shows the call, then goes on", async () => {
    const server = await toolServer({
      answer: () => ({ content: [{ type: "text", text: "Sent report.pdf." }] }),
    });
    const { session, events, done } = await open(
      [[SEND, { type: "say", pieces: ["Here it is."] }]],
      server.given,
    );
    await session.startTurn(turn);
    await done;
    expect(events.slice(1)).toEqual([
      { type: "turn_started", turnId: "t1" },
      { ...item, status: "running" },
      { ...item, status: "completed" },
      { type: "message", turnId: "t1", id: "t1:message:1", text: "Here it is.", streaming: false },
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
    // As an agent's program calls it: initialize, its notice, then the call, each with the token.
    expect(server.seen.map((each) => each.body.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
    expect(server.seen.every((each) => each.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(server.seen.map((each) => each.version)).toEqual([
      undefined,
      "2025-06-18",
      "2025-06-18",
    ]);
    expect(server.seen[2]!.body.params).toEqual({
      name: "send_file",
      arguments: { path: "out/report.pdf", caption: "The report" },
    });
    // The token is never in what the session shows.
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it("fails the call with the tool's words when the tool refuses, and goes on", async () => {
    const server = await toolServer({
      answer: () => ({ content: [{ type: "text", text: "No such file." }], isError: true }),
    });
    const { session, events, done } = await open(
      [[SEND, { type: "say", pieces: ["Sorry."] }]],
      server.given,
    );
    await session.startTurn(turn);
    await done;
    expect(events.filter((event) => event.type === "work_item").at(-1)).toEqual({
      ...item,
      status: "failed",
      detail: "No such file.",
    });
    expect(events.at(-1)).toEqual({ type: "turn_ended", turnId: "t1", outcome: "finished" });
  });

  it("names a task the call started, from the result's link", async () => {
    const server = await toolServer({
      answer: () => ({
        content: [
          { type: "text", text: "Started." },
          { type: "resource_link", uri: `${STARTED_TASK_ADDRESS}task-9`, name: "Started task" },
        ],
      }),
    });
    const { session, events, done } = await open(
      [[{ type: "tool", id: "call-1", tool: "start_task", input: { message: "Go" } }]],
      server.given,
    );
    await session.startTurn(turn);
    await done;
    expect(events.filter((event) => event.type === "work_item").at(-1)).toMatchObject({
      status: "completed",
      title: "clawtrate: start_task",
      startedTaskId: "task-9",
    });
  });

  it("fails the call when the server turns it away, or when the session has no tool server", async () => {
    const refused = await toolServer({ status: 401 });
    const first = await open([[SEND]], refused.given);
    await first.session.startTurn(turn);
    await first.done;
    expect(first.events.filter((event) => event.type === "work_item").at(-1)).toEqual({
      ...item,
      status: "failed",
      detail: "The tool server answered 401.",
    });

    const second = await open([[SEND]]);
    await second.session.startTurn(turn);
    await second.done;
    expect(second.events.filter((event) => event.type === "work_item").at(-1)).toEqual({
      ...item,
      status: "failed",
      detail: "The engine gave this session no tool server.",
    });
  });

  it("ends the call in flight when the turn is stopped, and settles it as interrupted", async () => {
    const server = await toolServer({ hold: true });
    const { session, events, done } = await open(
      [[SEND, { type: "say", pieces: ["never"] }]],
      server.given,
    );
    await session.startTurn(turn);
    await expect.poll(() => server.closedCalls.length).toBe(1);
    await session.interruptTurn();
    await done;
    // The connection the call held is closed.
    await server.closedCalls[0];
    expect(events.slice(-2)).toEqual([
      { ...item, status: "interrupted" },
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
    expect(events.some((event) => event.type === "message")).toBe(false);
  });
});
