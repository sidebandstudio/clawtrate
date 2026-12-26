// A run on an ACP agent ends at the program's answer to its prompt (#6070). Of what stands behind it
// in the same read, only a finished run's words join the reply. Scripted only.

import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import type { OpenSessionInput } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import type { AcpAgent } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { AcpSession } from "../../src/acp/session.ts";
import { type CodexProcess, spawnCodex } from "../../src/codex/transport.ts";
import { CONFIG, flush, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

const BASE: OpenSessionInput = { cwd: "/work", instructions: "", env: {}, model: "local/small" };
const CALL = { toolCallId: "c1", title: "Run ls", kind: "execute" };
const PERMISSION = {
  sessionId: SESSION,
  toolCall: CALL,
  options: [
    { optionId: "once", name: "Allow", kind: "allow_once" },
    { optionId: "no", name: "Reject", kind: "reject_once" },
  ],
};

async function open(process: CodexProcess, agent: AcpAgent = OPENCODE) {
  const adapter = new AcpAdapter({
    agent,
    version: "1",
    start: () => process,
    clock: new ManualClock(),
    host: { platform: "darwin", exists: () => false },
  });
  const session = await adapter.openSession(BASE);
  return { session, heard: new Heard(session) };
}

/** A run whose prompt is out, on a scripted program. */
async function run(agent?: AcpAgent) {
  const acp = new ScriptedAcp();
  const { session, heard } = await open(acp.process, agent);
  await session.startTurn({ turnId: "t1", text: "hi", files: [] });
  const { id } = await acp.next("session/prompt");
  /** The answer, read together with whatever the test sends right after it. */
  const answer = (stopReason: string) => acp.send({ jsonrpc: "2.0", id, result: { stopReason } });
  return { acp, session, heard, answer, id };
}

const replies = (heard: Heard, turnId = "t1") =>
  heard.of("message").flatMap((e) => (e.turnId === turnId && !e.streaming ? [e.text] : []));

describe("#6070: what comes behind a prompt's answer", () => {
  it.each([
    ["OpenCode", OPENCODE],
    ["Kiro", KIRO],
    ["GitHub Copilot", COPILOT],
  ])("#6070: of a finished run on %s, only the words of the same read join the reply, also behind a thought and a step", async (_, agent) => {
    const { acp, heard, answer } = await run(agent);
    acp.say("Ans");
    acp.say("wer.");
    answer("end_turn");
    acp.say(" The");
    acp.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Hm" } });
    acp.update({ sessionUpdate: "tool_call", ...CALL, status: "in_progress" });
    acp.say(" end.");
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    acp.say(" LATER");
    await flush();
    expect(replies(heard)).toEqual(["Answer. The end."]);
    expect(heard.of("work_item")).toEqual([]);
  });

  it("#6070: words and steps are no part of a stopped run", async () => {
    const { acp, session, heard, answer } = await run();
    acp.update({ sessionUpdate: "tool_call", ...CALL, status: "in_progress" });
    acp.say("Half");
    const stopping = session.interruptTurn();
    // Words on their way when Stop was pressed are the run's still.
    acp.say(" an answer");
    answer("cancelled");
    acp.say(" LATE");
    acp.update({ sessionUpdate: "tool_call_update", ...CALL, status: "completed" });
    await stopping;
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    expect(replies(heard)).toEqual(["Half an answer"]);
    expect(heard.of("work_item").at(-1)).toMatchObject({ status: "interrupted" });
  });

  it("#6070: words are no part of a stopped run whose program says that it finished", async () => {
    const { acp, session, heard, answer } = await run();
    acp.say("Half");
    const stopping = session.interruptTurn();
    answer("end_turn");
    acp.say(" LATE");
    await stopping;
    await heard.ended("t1");
    expect(replies(heard)).toEqual(["Half"]);
  });

  it("#6070: words are no part of a run its program ended early", async () => {
    const { acp, heard, answer } = await run();
    acp.say("Some");
    answer("max_tokens");
    acp.say(" LATE");
    expect(await heard.ended("t1")).toMatchObject({ outcome: "failed" });
    expect(replies(heard)).toEqual(["Some"]);
  });

  it("#6070: words are no part of a run that was answered with an error", async () => {
    const { acp, heard, id } = await run();
    acp.say("Some");
    acp.send({ jsonrpc: "2.0", id, error: { code: -32603, message: "broke" } });
    acp.say(" LATE");
    expect(await heard.ended("t1")).toMatchObject({ outcome: "failed" });
    expect(replies(heard)).toEqual(["Some"]);
  });

  it("#6070: a question never opens, and is declined", async () => {
    const { acp, heard, answer } = await run();
    answer("end_turn");
    const asked = acp.ask("session/request_permission", PERMISSION);
    expect((await asked).result).toEqual({ outcome: { outcome: "cancelled" } });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(heard.of("request")).toEqual([]);
    expect(heard.of("notice")).toMatchObject([
      { notice: { text: 'OpenCode asked something outside a turn: "Run ls". It was declined.' } },
    ]);
  });

  it("#6070: a reply that comes whole behind the answer is one, and its program isn't asked for the chat", async () => {
    const acp = new ScriptedAcp();
    let asked = 0;
    const gone = async () => ++asked > 0;
    const session = new AcpSession(OPENCODE, { process: acp.process, gone }, BASE);
    await session.open("1");
    const heard = new Heard(session);
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const { id } = await acp.next("session/prompt");
    acp.send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    acp.say("Yes.");
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(replies(heard)).toEqual(["Yes."]);
    expect(asked).toBe(0);
  });

  it("#6070: what the chat has cost so far still counts", async () => {
    const { acp, heard, answer } = await run();
    const cost = (amount: number) =>
      acp.update({
        sessionUpdate: "usage_update",
        used: 1,
        size: 2,
        cost: { amount, currency: "USD" },
      });
    cost(0.1);
    answer("end_turn");
    cost(0.25);
    await heard.ended("t1");
    expect(heard.of("usage")).toMatchObject([
      { turnId: "t1", of: "conversation", count: { cost: { amount: 0.1 } } },
      { turnId: "t1", of: "conversation", count: { cost: { amount: 0.25 } } },
    ]);
    expect(heard.events.at(-1)).toMatchObject({ type: "turn_ended" });
  });

  it("#6070: once the next prompt is out, late words join its run, as nothing says whose they are", async () => {
    const { acp, session, heard, answer } = await run();
    acp.say("First.");
    answer("end_turn");
    await heard.ended("t1");
    await session.startTurn({ turnId: "t2", text: "next", files: [] });
    const next = await acp.next("session/prompt");
    acp.say("LATE ");
    acp.say("Second.");
    next.answer({ stopReason: "end_turn" });
    await heard.ended("t2");
    expect(replies(heard)).toEqual(["First."]);
    expect(replies(heard, "t2")).toEqual(["LATE Second."]);
  });
});

/** The real reading of a program's output, whose program answers a prompt with `reads`. */
function program(reads: (lines: (...frames: object[]) => Buffer, id: unknown) => Buffer[]) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: () => child.emit("exit", null, "SIGTERM"),
  });
  const lines = (...frames: object[]) =>
    Buffer.from(
      frames.map((frame) => `${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`).join(""),
    );
  createInterface({ input: child.stdin }).on("line", async (line) => {
    const { id, method } = JSON.parse(line) as { id?: number; method: string };
    if (method === "initialize")
      child.stdout.write(
        lines({
          id,
          result: { protocolVersion: 1, agentInfo: { name: "Scripted", version: "1.19.6" } },
        }),
      );
    if (method === "session/new")
      child.stdout.write(lines({ id, result: { sessionId: SESSION, configOptions: CONFIG } }));
    if (method !== "session/prompt") return;
    for (const read of reads(lines, id)) {
      child.stdout.write(read);
      await new Promise((resolve) => setImmediate(resolve));
    }
  });
  return spawnCodex(
    { command: "stand-in", args: [], cwd: "/work", env: {} },
    (() => child) as unknown as typeof spawn,
  );
}

describe("#6070: words before the answer always show, and words behind it that come in its read", () => {
  const says = (text: string) => ({
    method: "session/update",
    params: {
      sessionId: SESSION,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });

  it.each([
    ["all in one read", undefined, "Grüße. Schön."],
    ["the read cut inside a letter before it", "ü", "Grüße. Schön."],
    ["the read cut inside the answer", "end_turn", "Grüße. Schön."],
    // Those words are whole only in the read after, once the run has ended.
    ["the read cut inside a letter behind it", "ö", "Grüße."],
  ])("#6070: %s", async (_, at, reply) => {
    const process = program((lines, id) => {
      const all = lines(
        says("Grü"),
        says("ße."),
        { id, result: { stopReason: "end_turn" } },
        says(" Schön."),
      );
      if (at === undefined) return [all];
      const cut = all.indexOf(at) + 1;
      return [all.subarray(0, cut), all.subarray(cut)];
    });
    const { session, heard } = await open(process);
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(replies(heard)).toEqual([reply]);
    await session.close();
  });
});
