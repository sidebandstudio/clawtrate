// With nothing chosen, every way an agent's program is started or continued says standard speed,
// so a program whose own default is its faster mode never runs in it unasked; and the look sends
// nothing that can run a model. Stand-ins answer for both programs; nothing is run.
//
// The engine starts or continues a program in these ways, each of them here: a turn (a person's
// message, a check-in's run and another bot's message each start one, with the same choice: the
// engine's own test shows they reach the adapter as turns at standard), a message steered into a
// running turn, a resumed conversation, a task's name, and the look.
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  ClaudeAdapter,
  CodexAdapter,
  type AgentEvent,
  type AgentSession,
  type AgentTransport,
  type ProgramCall,
} from "../src/index.ts";
import type { RunQuery } from "../src/claude/launch.ts";
import { AsyncQueue } from "../src/claude/queue.ts";
import { PROGRAM } from "./windows-host.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

/**
 * A folder with files named `claude` and `codex` (on Windows `claude.exe` and `codex.exe`,
 * starting as a program does, `PROGRAM`) that nothing runs: they are only found.
 */
const folder = mkdtempSync(join(tmpdir(), "speed-test-"));
for (const name of ["claude", "codex"]) {
  const windows = process.platform === "win32";
  const path = join(folder, windows ? `${name}.exe` : name);
  writeFileSync(path, windows ? PROGRAM : "#!/bin/sh\nexit 1\n");
  chmodSync(path, 0o755);
}
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const env = { PATH: folder };

/** A name call's program: what it was asked, and a name as its answer. */
function nameStandIn(stdout: string) {
  const calls: ProgramCall[] = [];
  const start = (call: ProgramCall) => {
    calls.push(call);
    return { ended: Promise.resolve({ code: 0, stdout }), stop() {} };
  };
  return { calls, start };
}

type Frame = { id?: number; method?: string; params?: Record<string, unknown> };

/**
 * A stand-in `codex app-server` whose turns end only once a message is steered into them, or at
 * once with `quick`.
 */
function codexStandIn() {
  const sent: Frame[] = [];
  let turns = 0;
  const start = () => {
    const frames = new EventEmitter();
    const emit = (frame: unknown) => queueMicrotask(() => frames.emit("frame", frame));
    let running: string | undefined;
    const end = () => {
      const turn = { id: running, items: [], status: "completed", error: null };
      emit({ method: "turn/completed", params: { threadId: "thread-1", turn } });
    };
    const transport: AgentTransport = {
      send(frame) {
        const { id, method } = frame as Frame;
        sent.push(frame as Frame);
        if (id === undefined) return;
        const thread = { thread: { id: "thread-1" } };
        if (method === "thread/start" || method === "thread/resume") {
          return emit({ id, result: thread });
        }
        if (method === "account/read") {
          return emit({ id, result: { account: null, requiresOpenaiAuth: false } });
        }
        if (method === "model/list") return emit({ id, result: { data: [], nextCursor: null } });
        if (method === "turn/start") {
          running = `codex-turn-${++turns}`;
          emit({ id, result: { turn: { id: running, items: [], status: "inProgress" } } });
          return emit({
            method: "turn/started",
            params: { threadId: "thread-1", turn: { id: running } },
          });
        }
        if (method === "turn/steer") {
          emit({ id, result: { turnId: running } });
          return end();
        }
        emit({ id, result: {} });
      },
      onFrame(listener) {
        frames.on("frame", listener);
        return () => frames.off("frame", listener);
      },
      onExit: () => () => {},
    };
    return { transport, stop() {} };
  };
  return { sent, start };
}

/** A stand-in for the SDK's query: each user message is noted, and the turn's last one answered. */
function claudeStandIn() {
  const opened: Options[] = [];
  const prompts: unknown[] = [];
  const run: RunQuery = ({ prompt, options }) => {
    opened.push(options);
    const out = new AsyncQueue<SDKMessage>();
    void (async () => {
      for await (const message of prompt) {
        prompts.push(message);
        // The first message waits for a steer; the steer's result ends the turn with both.
        if (prompts.length % 2 === 1) continue;
        out.push({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "ok",
          session_id: "s1",
          uuid: message.uuid,
          user_message_uuids: (prompts.slice(-2) as { uuid: string }[]).map((each) => each.uuid),
        } as unknown as SDKMessage);
      }
    })();
    return {
      [Symbol.asyncIterator]: () => out,
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      close: () => out.end(),
    };
  };
  return { opened, prompts, run };
}

/** A turn, a message steered into it, and its end. */
async function turnAndSteer(session: AgentSession) {
  const ended = new Promise<AgentEvent>((resolve) =>
    session.subscribe((event) => {
      if (event.type === "turn_ended") resolve(event);
    }),
  );
  await session.startTurn({ turnId: "t1", text: "hi", files: [], choice: { fast: false } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await session.steerTurn({ text: "and this" });
  return ended;
}

const look = { env, cwd: "/tmp", signal: new AbortController().signal };

describe("standard speed unless asked, wherever a program is started or continued", () => {
  it("Codex: a turn, a steer, a resumed conversation, a task's name and the look", async () => {
    const codex = codexStandIn();
    const named = nameStandIn("A name\n");
    const adapter = new CodexAdapter({
      version: "0.0.0",
      start: codex.start,
      startProgram: named.start,
    });

    const fresh = await adapter.openSession({ cwd: "/tmp", instructions: "", env });
    expect(await turnAndSteer(fresh)).toMatchObject({ outcome: "finished" });
    const resumed = await adapter.openSession({
      cwd: "/tmp",
      instructions: "",
      env,
      resumeSessionId: "thread-1",
    });
    expect(await turnAndSteer(resumed)).toMatchObject({ outcome: "finished" });
    const methods = codex.sent.map((frame) => frame.method);
    expect(methods.filter((method) => method === "thread/resume")).toHaveLength(1);
    // Each turn says standard; a steer joins the running turn and cannot change its speed.
    const starts = codex.sent.filter((frame) => frame.method === "turn/start");
    expect(starts.map((frame) => frame.params?.serviceTier)).toEqual(["default", "default"]);
    for (const steer of codex.sent.filter((frame) => frame.method === "turn/steer")) {
      expect(Object.keys(steer.params ?? {}).sort()).toEqual([
        "expectedTurnId",
        "input",
        "threadId",
      ]);
    }

    await adapter.nameTask({ text: "Why does login fail?", env, cwd: "/tmp" });
    const nameCall = named.calls.find((call) => call.args[0] === "exec");
    expect(nameCall?.args).toEqual(expect.arrayContaining(["-c", 'service_tier="default"']));

    codex.sent.length = 0;
    await adapter.look(look);
    expect(codex.sent.map((frame) => frame.method)).toEqual([
      "initialize",
      "initialized",
      "account/read",
      "account/rateLimits/read",
      "model/list",
    ]);
  });

  it("Claude Code: a turn, a steer, a resumed conversation, a task's name and the look", async () => {
    const claude = claudeStandIn();
    const named = nameStandIn(JSON.stringify({ type: "result", result: "A name" }));
    const adapter = new ClaudeAdapter({
      run: claude.run,
      newUuid: () => crypto.randomUUID(),
      startProgram: (call) =>
        call.args[0] === "--version"
          ? { ended: Promise.resolve({ code: 0, stdout: "2.1.326\n" }), stop() {} }
          : call.args[0] === "auth"
            ? {
                ended: Promise.resolve({ code: 0, stdout: '{"loggedIn":true}' }),
                stop() {},
              }
            : named.start(call),
      managedToolServersPath: join(folder, "none.json"),
    });

    const fresh = await adapter.openSession({ cwd: "/tmp", instructions: "", env });
    expect(await turnAndSteer(fresh)).toMatchObject({ outcome: "finished" });
    const resumed = await adapter.openSession({
      cwd: "/tmp",
      instructions: "",
      env,
      resumeSessionId: "s1",
    });
    expect(await turnAndSteer(resumed)).toMatchObject({ outcome: "finished" });
    expect(claude.opened.map((options) => [options.resume, options.settings])).toEqual([
      [undefined, { fastMode: false }],
      ["s1", { fastMode: false }],
    ]);
    // A steer is one more message into the same query, which keeps its speed.
    expect(claude.prompts).toHaveLength(4);

    await adapter.nameTask({ text: "Why does login fail?", env, cwd: "/tmp" });
    const settings = named.calls[0]?.args[named.calls[0].args.indexOf("--settings") + 1];
    expect(JSON.parse(String(settings))).toMatchObject({ fastMode: false });

    // The look's query gives no message, so nothing reaches a model.
    await adapter.look(look);
    expect(claude.opened).toHaveLength(3);
    expect(claude.prompts).toHaveLength(4);
  });
});
