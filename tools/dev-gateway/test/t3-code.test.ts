// The T3 Code stand-in (t3-code-mcp.ts): its send tool's answers, and how an instance gets it.
import { readdirSync, realpathSync, rmSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, openInstance, recordedStartOptions, start } from "../src/cli.ts";
import {
  createT3Code,
  T3_CODE_PINNED,
  T3_ENVIRONMENT,
  T3_MESSAGE_MAX,
  T3_MISSING_THREAD,
  T3_THREADS,
  t3Link,
} from "../src/t3-code-mcp.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-t3-")));
  temps.push(dir);
  return dir;
}

type Result = {
  content: { type: string; text: string }[];
  structuredContent: Record<string, unknown>;
  isError?: boolean;
};

describe("the T3 Code stand-in", () => {
  const call = (server: ReturnType<typeof createT3Code>, args: Record<string, unknown>) =>
    server.handle({
      id: 1,
      method: "tools/call",
      params: { name: "t3_thread_send", arguments: args },
    })!.result as Result;

  it("offers only the send tool, named and shaped as T3 Code's, and says which build it mirrors", () => {
    const server = createT3Code();
    const init = server.handle({ id: 1, method: "initialize", params: {} })!.result as {
      serverInfo: { name: string; version: string };
    };
    expect(init.serverInfo).toEqual({ name: "T3 Code", version: T3_CODE_PINNED });
    const tools = (
      server.handle({ id: 2, method: "tools/list" })!.result as {
        tools: { name: string; inputSchema: { properties: object; required: string[] } }[];
      }
    ).tools;
    expect(tools.map((t) => t.name)).toEqual(["t3_thread_send"]);
    expect(Object.keys(tools[0]!.inputSchema.properties)).toEqual([
      "environmentId",
      "threadId",
      "message",
      "mode",
      "freshContext",
      "clientRequestId",
    ]);
    expect(tools[0]!.inputSchema.required).toEqual(["threadId", "message"]);
    expect(server.handle({ method: "notifications/initialized" })).toBeNull();
  });

  it("answers a send with T3 Code's result fields, as structured content and the same JSON as text", () => {
    const server = createT3Code();
    const [thread] = T3_THREADS;
    const sent = call(server, { threadId: thread, message: "Fix the login form.", mode: "queue" });
    const expected = {
      threadId: thread,
      link: t3Link(thread),
      messageId: "message-1",
      runId: "run-1",
      status: "queued",
      delivery: "queued",
    };
    expect(sent).toEqual({
      content: [{ type: "text", text: JSON.stringify(expected) }],
      structuredContent: expected,
    });
    expect(expected.link).toBe(
      "https://t3-code.example/threads/env-stand-in/mcp%3A4f1c9a2e-6b3d-4e8a-9c71-2d5e8f0a3b16",
    );
    // The same calls on a new server get the same answers.
    expect(
      call(createT3Code(), { threadId: thread, message: "Fix the login form.", mode: "queue" }),
    ).toEqual(sent);
  });

  it("starts an idle thread, then steers it; restarts and fresh context never steer", () => {
    const server = createT3Code();
    const thread = T3_THREADS[1];
    const delivery = (args: Record<string, unknown>) =>
      call(server, { threadId: thread, message: "Go on.", ...args }).structuredContent;
    expect(delivery({})).toMatchObject({ delivery: "started", status: "running", runId: "run-1" });
    expect(delivery({ mode: "auto" })).toMatchObject({ delivery: "steered", runId: "run-1" });
    expect(delivery({ freshContext: true })).toMatchObject({ delivery: "queued", runId: "run-2" });
    expect(delivery({ mode: "restart" })).toMatchObject({ delivery: "restarted", runId: "run-3" });
    expect(delivery({ mode: "steer" })).toMatchObject({ delivery: "steered", runId: "run-3" });
  });

  it("refuses with T3 Code's failure: an unknown thread, another environment, a bad message, steering nothing", () => {
    const server = createT3Code();
    const failure = (args: Record<string, unknown>) => {
      const out = call(server, args);
      expect(out.isError).toBe(true);
      expect(JSON.parse(out.content[0]!.text)).toEqual(out.structuredContent);
      expect(out.structuredContent._tag).toBe("OrchestratorMcpFailure");
      return [out.structuredContent.code, out.structuredContent.message];
    };
    const [thread] = T3_THREADS;
    expect(failure({ threadId: T3_MISSING_THREAD, message: "Hi." })).toEqual([
      "thread_not_found",
      `No thread ${T3_MISSING_THREAD} in this environment.`,
    ]);
    expect(failure({ threadId: thread, environmentId: "env-other", message: "Hi." })).toEqual([
      "invalid_request",
      `The stand-in holds only environment ${T3_ENVIRONMENT}, not env-other.`,
    ]);
    expect(failure({ threadId: thread, message: "x".repeat(T3_MESSAGE_MAX + 1) })[0]).toBe(
      "invalid_request",
    );
    expect(failure({ threadId: thread, message: " " })[0]).toBe("invalid_request");
    expect(failure({ threadId: thread, message: "Hi.", mode: "later" })[0]).toBe("invalid_request");
    expect(failure({ threadId: thread, message: "Hi.", mode: "steer" })[0]).toBe(
      "thread_not_sendable",
    );
    // A refused call starts nothing.
    expect(call(server, { threadId: thread, message: "Hi." }).structuredContent).toMatchObject({
      delivery: "started",
      messageId: "message-1",
    });
  });

  it("names its own environment explicitly, and replays a repeated request key", () => {
    const server = createT3Code();
    const [thread] = T3_THREADS;
    const args = {
      threadId: thread,
      environmentId: T3_ENVIRONMENT,
      message: "Hi.",
      clientRequestId: "k1",
    };
    const first = call(server, args);
    expect(call(server, args)).toEqual(first);
    expect(call(server, { ...args, clientRequestId: "k2" }).structuredContent.messageId).toBe(
      "message-2",
    );
  });
});

describe("--with-t3-code", () => {
  it("is refused on the default instance before anything is touched", async () => {
    const home = temp();
    await expect(
      start(openInstance(null, { home, runRoot: join(home, "run") }), { t3Code: true }),
    ).rejects.toThrow("the default instance never has the T3 Code stand-in; use --instance <name>");
    expect(readdirSync(home)).toEqual([]);
  });

  it("is a start option only", async () => {
    for (const command of ["status", "stop", "seed", "reset"]) {
      await expect(main([command, "--instance", "probe", "--with-t3-code"], {})).rejects.toThrow(
        `--with-t3-code is a start option; ${command} does not take it`,
      );
    }
  });

  it("is read back from the record of start options", () => {
    const runDir = temp();
    for (const [text, ok] of [
      ['{"t3Code":true}', true],
      ['{"images":true,"t3Code":true}', true],
      ['{"t3Code":"yes"}', false],
    ] as const) {
      writeFileSync(join(runDir, "start-options.json"), text);
      if (ok) expect(recordedStartOptions({ runDir })).toEqual(JSON.parse(text));
      else expect(() => recordedStartOptions({ runDir })).toThrow(/not a record of start options/);
    }
  });
});
