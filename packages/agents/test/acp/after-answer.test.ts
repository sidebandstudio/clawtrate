// A run on an ACP agent ends at the program's answer to its prompt (#6070). Of what stands behind it
// in the same read, only a finished run's words join the reply, and a step it shows still ends. The
// rest shows nowhere, but still counts for the checks. Scripted only.

import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { OpenSessionInput } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import type { AcpAgent } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { AcpSession, CANCEL_WAIT_MS } from "../../src/acp/session.ts";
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
  const clock = new ManualClock();
  const adapter = new AcpAdapter({
    agent,
    version: "1",
    start: () => process,
    clock,
    host: { platform: "darwin", exists: () => false },
  });
  const session = await adapter.openSession(BASE);
  return { session, heard: new Heard(session), clock };
}

/** A run whose prompt is out, on a scripted program. */
async function run(agent?: AcpAgent) {
  const acp = new ScriptedAcp();
  const { session, heard, clock } = await open(acp.process, agent);
  await session.startTurn({ turnId: "t1", text: "hi", files: [] });
  const { id } = await acp.next("session/prompt");
  /** The answer, read together with whatever the test sends right after it. */
  const answer = (stopReason: string) => acp.send({ jsonrpc: "2.0", id, result: { stopReason } });
  return { acp, session, heard, answer, id, clock };
}

const ENDS = {
  "a finished": { result: { stopReason: "end_turn" } },
  "a failed": { error: { code: -32603, message: "broke" } },
};
const THOUGHT = { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Hm" } };
const STEP = { sessionUpdate: "tool_call", ...CALL, status: "in_progress" };
const RAN = { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" };
const LEFT = { sessionUpdate: "current_mode_update", currentModeId: "plan" };
const spent = (amount: number) => ({
  sessionUpdate: "usage_update",
  used: 1,
  size: 2,
  cost: { amount, currency: "USD" },
});

/**
 * A run of a bot that asks first, whose program is held to the mode "build". Whether it still has
 * the chat is asked as an empty or failed run ends, and answered by `says`.
 */
async function asking() {
  const acp = new ScriptedAcp();
  let says = (_: boolean) => {};
  const gone = vi.fn(() => new Promise<boolean>((resolve) => (says = resolve)));
  const session = new AcpSession(
    OPENCODE,
    { process: acp.process, gone, rulesInForce: async () => [] },
    { ...BASE, permissionMode: "ask", mode: "build" },
  );
  await session.open("1");
  const heard = new Heard(session);
  await session.startTurn({ turnId: "t1", text: "hi", files: [] });
  const { id } = await acp.next("session/prompt");
  const answer = (how: object) => acp.send({ jsonrpc: "2.0", id, ...how });
  return { acp, session, heard, answer, gone, says: (is: boolean) => says(is) };
}

const replies = (heard: Heard, turnId = "t1") =>
  heard.of("message").flatMap((e) => (e.turnId === turnId && !e.streaming ? [e.text] : []));

describe("#6070: what comes behind a prompt's answer", () => {
  it.each([
    ["OpenCode", OPENCODE],
    ["Kiro", KIRO],
    ["GitHub Copilot", COPILOT],
  ])(
    "#6070: of a finished run on %s, only the words of the same read join the reply, also behind a thought and a step",
    async (_, agent) => {
      const { acp, heard, answer } = await run(agent);
      acp.say("Ans");
      acp.say("wer.");
      answer("end_turn");
      acp.say(" The");
      acp.update(THOUGHT);
      acp.update(STEP);
      acp.say(" end.");
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      acp.say(" LATER");
      await flush();
      expect(replies(heard)).toEqual(["Answer. The end."]);
      expect(heard.of("work_item")).toEqual([]);
    },
  );

  it("#6070: a finished run's step that shows already ends as it says, with nothing else new, and one that doesn't never shows", async () => {
    const { acp, heard, answer } = await run();
    const step = (toolCallId: string, more: object) =>
      acp.update({ sessionUpdate: "tool_call_update", toolCallId, ...more });
    acp.update(STEP);
    const file = {
      toolCallId: "c2",
      title: "Write",
      kind: "edit",
      locations: [{ path: "/work/a" }],
    };
    acp.update({ sessionUpdate: "tool_call", ...file, status: "in_progress" });
    acp.say("Answer.");
    answer("end_turn");
    step("c1", { status: "completed", title: "Other", rawInput: { late: true } });
    step("c2", { status: "failed" });
    step("c3", { status: "completed", title: "Unknown" });
    acp.say(" The end.");
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    const [first, second, ...ends] = heard.of("work_item");
    expect([first, second]).toMatchObject([
      { title: "Run ls", status: "running" },
      { title: "Write", status: "running" },
    ]);
    expect(ends).toEqual([
      { ...first, status: "completed" },
      {
        ...second,
        status: "failed",
        changes: [{ path: "/work/a", kind: "changed", applied: false }],
      },
    ]);
    expect(replies(heard)).toEqual(["Answer. The end."]);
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

  it("#6070: words and steps are no part of a run that was answered with an error", async () => {
    const { acp, heard, id } = await run();
    acp.update(STEP);
    acp.say("Some");
    acp.send({ jsonrpc: "2.0", id, error: { code: -32603, message: "broke" } });
    acp.say(" LATE");
    acp.update(RAN);
    expect(await heard.ended("t1")).toMatchObject({ outcome: "failed" });
    expect(heard.of("work_item").at(-1)).toMatchObject({ status: "interrupted" });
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
    acp.update(spent(0.1));
    answer("end_turn");
    acp.update(spent(0.25));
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

describe("#5636: a run the person stopped", () => {
  const STOPPED = [{ type: "turn_ended", turnId: "t1", outcome: "stopped" }];

  it.each(
    [OPENCODE, KIRO, COPILOT].flatMap((agent) =>
      ["end_turn", "cancelled", "max_tokens"].map((reason) => [agent.name, reason, agent] as const),
    ),
  )(
    "#5636: on %s is stopped when it answers %s, and the next ends as it says",
    async (_, reason, agent) => {
      const { acp, session, heard, answer } = await run(agent);
      acp.say("Half");
      const stopping = session.interruptTurn();
      answer(reason);
      await stopping;
      expect(heard.of("turn_ended")).toEqual(STOPPED);
      expect(replies(heard)).toEqual(["Half"]);
      await session.startTurn({ turnId: "t2", text: "next", files: [] });
      (await acp.next("session/prompt")).answer({ stopReason: "end_turn" });
      expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
    },
  );

  const agents = [OPENCODE, KIRO, COPILOT].map((agent) => [agent.name, agent] as const);
  it.each(agents)("#5636: on %s is stopped when it never answers", async (_, agent) => {
    const { session, heard, clock } = await run(agent);
    const stopping = session.interruptTurn();
    clock.pass(CANCEL_WAIT_MS);
    await stopping;
    expect(heard.of("turn_ended")).toEqual(STOPPED);
  });

  it.each([
    ["a sign-in it needs", -32000, "Sign in first", { kind: "auth_required" }],
    ["a limit", -32603, "Limit reached", { kind: "other", message: "Limit reached" }],
  ])(
    "#5636: still says %s that comes as an error after Stop",
    async (_, code, message, failure) => {
      const { acp, session, heard, id } = await run();
      const stopping = session.interruptTurn();
      acp.send({ jsonrpc: "2.0", id, error: { code, message } });
      await stopping;
      expect(heard.of("turn_ended")).toMatchObject([{ outcome: "failed", failure }]);
    },
  );

  it.each([
    ["a finished", { outcome: "finished" }],
    ["a failed", { outcome: "failed" }],
  ] as const)("#5636: %s run answered before Stop stays so", async (which, end) => {
    const { acp, session, heard, id } = await run();
    acp.say("Whole.");
    acp.send({ jsonrpc: "2.0", id, ...ENDS[which] });
    await session.interruptTurn();
    expect(heard.of("turn_ended")).toMatchObject([end]);
    expect(replies(heard)).toEqual(["Whole."]);
  });
});

describe("#6070: what comes behind the answer still counts for the checks", () => {
  const RULES_LEFT = { outcome: "failed", failure: { kind: "other", rulesLeft: true } };
  const RAN_UNASKED = {
    outcome: "failed",
    failure: { message: "OpenCode's question could no longer be answered, so its run ended." },
  };

  it.each(["a finished", "a failed"] as const)(
    "#6070: %s run of a bot that asks first ends its program when it says it left the rules",
    async (which) => {
      const { acp, heard, answer } = await asking();
      acp.say("Done.");
      answer(ENDS[which]);
      acp.update(LEFT);
      expect(await heard.ended("t1")).toMatchObject(RULES_LEFT);
      expect(acp.exited).toBe(true);
    },
  );

  it("#6070: it does so too in a later read, while the program is asked if it has the chat", async () => {
    const { acp, heard, answer, gone } = await asking();
    answer(ENDS["a failed"]);
    await flush();
    expect(gone).toHaveBeenCalledTimes(1);
    acp.update(LEFT);
    expect(await heard.ended("t1")).toMatchObject(RULES_LEFT);
    expect(acp.exited).toBe(true);
  });

  it.each(["a finished", "a failed"] as const)(
    "#6070: %s run ends its program when a step ran while its question was open",
    async (which) => {
      const { acp, heard, answer } = await asking();
      void acp.ask("session/request_permission", PERMISSION);
      answer(ENDS[which]);
      acp.update(RAN);
      expect(await heard.ended("t1")).toMatchObject(RAN_UNASKED);
      expect(acp.exited).toBe(true);
    },
  );

  it.each([
    ["in the same read", false],
    ["while the program is asked if it has the chat", true],
  ])(
    "#6070: a step that runs though its question came behind the answer ends the program, %s",
    async (_, later) => {
      const { acp, heard, answer } = await asking();
      answer(ENDS["a failed"]);
      if (later) await flush();
      const asked = acp.ask("session/request_permission", PERMISSION);
      acp.update(RAN);
      expect((await asked).result).toEqual({ outcome: { outcome: "cancelled" } });
      expect(await heard.ended("t1")).toMatchObject(RAN_UNASKED);
      expect(acp.exited).toBe(true);
    },
  );

  it.each([
    ["stays stopped", "execute", { outcome: "stopped" }],
    ["fails when its file was still to be looked up", "read", RAN_UNASKED],
  ])(
    "#6070: a stopped run %s when a step runs though its question came behind the answer",
    async (_, kind, end) => {
      const { acp, session, heard, answer } = await asking();
      void session.interruptTurn();
      answer({ result: { stopReason: "cancelled" } });
      void acp.ask("session/request_permission", {
        ...PERMISSION,
        toolCall: { ...CALL, kind },
      });
      acp.update(RAN);
      expect(await heard.ended("t1")).toMatchObject(end);
    },
  );

  it.each([
    ["a step", STEP],
    ["thinking", THOUGHT],
  ])(
    "#6070: a failed run whose chat is gone had begun when %s came behind the answer, and doesn't show it",
    async (_, late) => {
      const { acp, heard, answer, says } = await asking();
      answer(ENDS["a failed"]);
      acp.update(late);
      await flush();
      says(true);
      expect(await heard.ended("t1")).toMatchObject({
        failure: { conversationGone: true, acted: true },
      });
      expect(heard.of("work_item")).toEqual([]);
    },
  );

  it("#6070: it had begun too when a question came there", async () => {
    const { acp, heard, answer, says } = await asking();
    answer(ENDS["a failed"]);
    void acp.ask("session/request_permission", PERMISSION);
    await flush();
    says(true);
    expect(await heard.ended("t1")).toMatchObject({
      failure: { conversationGone: true, acted: true },
    });
  });

  it("#6070: a failed run whose chat is gone had not begun when nothing came", async () => {
    const { heard, answer, says } = await asking();
    answer(ENDS["a failed"]);
    await flush();
    says(true);
    const { failure } = (await heard.ended("t1")) as { failure?: object };
    expect(failure).toMatchObject({ conversationGone: true });
    expect(failure).not.toHaveProperty("acted");
  });

  it.each(["a finished", "a failed"] as const)(
    "#6070: the cost in a later read isn't %s run's, though its program is still asked if it has the chat",
    async (which) => {
      const { acp, heard, answer, gone, says } = await asking();
      answer(ENDS[which]);
      await flush();
      expect(gone).toHaveBeenCalledTimes(1);
      acp.update(spent(0.5));
      says(false);
      await heard.ended("t1");
      expect(heard.of("usage")).toEqual([]);
    },
  );
});

/** The real reading of a program's output, whose program answers a prompt with `reads`. */
function program(
  reads: (lines: (...frames: object[]) => Buffer, id: unknown) => Buffer[],
  opening: (id: unknown) => object[] = (id) => [
    { id, result: { sessionId: SESSION, configOptions: CONFIG } },
  ],
) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: () => child.emit("exit", null, "SIGTERM"),
  });
  child.stdin.once("finish", () => child.emit("exit", 0, null));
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
    if (method === "session/new") child.stdout.write(lines(...opening(id)));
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

it.each([KIRO, OPENCODE, COPILOT])(
  "#6839: the first message on $name uses the model sent in the same write as the new session",
  async (agent) => {
    const settings = (sessionId: string, configOptions: typeof CONFIG) => ({
      method: "session/update",
      params: { sessionId, update: { sessionUpdate: "config_option_update", configOptions } },
    });
    let prompts = 0;
    const process = program(
      (lines, id) => {
        prompts++;
        return [lines({ id, result: { stopReason: "end_turn" } })];
      },
      (id) => [
        { id, result: { sessionId: SESSION, configOptions: [] } },
        settings(SESSION, CONFIG),
        settings("another", []),
      ],
    );
    const clock = new ManualClock();
    const session = new AcpSession(agent, { process }, BASE, clock);
    try {
      const opening = session.open("1");
      await flush();
      if (agent.modelSettingWaitMs) clock.pass(agent.modelSettingWaitMs);
      await opening;
      const heard = new Heard(session);
      expect(heard.events[0]).toMatchObject({ agentSessionId: SESSION, model: "local/small" });
      await session.startTurn({
        turnId: "t1",
        text: "Hello",
        files: [],
        choice: { model: "local/small", fast: false },
      });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      expect(prompts).toBe(1);
    } finally {
      await session.close();
    }
  },
);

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
