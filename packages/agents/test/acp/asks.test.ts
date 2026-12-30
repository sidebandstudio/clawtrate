// What an ACP agent asks the person: a permission, a question of OpenCode's, and a request the
// adapter cannot read. Each is shown and answered by the person; none is answered for them or
// dropped. Scripted only.

import { describe, expect, it } from "vitest";
import { OwnSettings, type RequestAnswer } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { openCodeQuestions, OPENCODE } from "../../src/acp/opencode.ts";
import { flush, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

async function turn(beforeActing = () => {}, workSettings?: OwnSettings) {
  const acp = new ScriptedAcp();
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1",
    start: () => acp.process,
    clock: new ManualClock(),
  });
  const session = await adapter.openSession({
    beforeActing,
    ...(workSettings && { workSettings }),
    cwd: "/work",
    instructions: "",
    env: {},
    model: "local/small",
  });
  const heard = new Heard(session);
  await session.startTurn({ turnId: "t1", text: "go", files: [] });
  const prompt = await acp.next("session/prompt");
  return { acp, session, heard, prompt };
}

const PERMISSION = {
  sessionId: SESSION,
  toolCall: { toolCallId: "c1", title: "Run rm -rf build", kind: "execute", status: "pending" },
  options: [
    { optionId: "once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
  ],
};

describe("a permission request", () => {
  it("#4484: a remote permission naming only a title cannot grant access to the computer", async () => {
    const { acp, session, heard } = await turn(undefined, new OwnSettings("/work"));
    const reply = await acp.ask("session/request_permission", PERMISSION, 7);
    expect(reply.result).toEqual({ outcome: { outcome: "cancelled" } });
    expect(heard.of("request")).toEqual([]);
    expect(heard.of("notice")).toMatchObject([
      { notice: { kind: "warning", text: expect.stringContaining("couldn't check") } },
    ]);
    await session.close();
  });

  it("#2531: ACP sends no approval after switch-off", async () => {
    let off = false;
    const { acp, session } = await turn(() => {
      if (off) throw new Error("Off");
    });
    void acp.ask("session/request_permission", PERMISSION, 7);
    await flush();
    off = true;
    await expect(
      session.respond({ requestId: "acp:7", answer: { optionId: "allow_once" } }),
    ).rejects.toThrow("Off");
    expect(acp.answered(7)).toBe(false);
    await session.close();
  });

  it("shows the call with the options every program's has, and sends the agent's own for the choice", async () => {
    const { acp, session, heard } = await turn();
    const answered = acp.ask("session/request_permission", PERMISSION, 7);
    await flush();
    expect(heard.of("request")).toEqual([
      {
        type: "request",
        turnId: "t1",
        id: "acp:7",
        kind: "approval",
        prompt: "Run rm -rf build",
        options: [
          { id: "allow_once", label: "Allow once" },
          { id: "decline", label: "Don't allow" },
        ],
        status: "open",
        itemId: "t1:tool:c1",
      },
    ]);
    expect(acp.answered(7)).toBe(false);
    await session.respond({ requestId: "acp:7", answer: { optionId: "allow_once" } });
    expect(await answered).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: { outcome: { outcome: "selected", optionId: "once" } },
    });
    expect(heard.of("request").at(-1)).toMatchObject({ status: "answered" });
  });

  it.each([
    ["has run", { status: "completed" }],
    [
      "shows its output",
      {
        status: "in_progress",
        content: [{ type: "content", content: { type: "text", text: "a" } }],
      },
    ],
  ])("#5467: ends the turn when its call %s while it is still open", async (_, said) => {
    const { acp, heard } = await turn();
    const answered = acp.ask("session/request_permission", PERMISSION, 7);
    acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", ...said });
    expect((await answered).result).toEqual({ outcome: { outcome: "cancelled" } });
    expect(heard.of("turn_ended")).toEqual([
      {
        type: "turn_ended",
        turnId: "t1",
        outcome: "failed",
        failure: {
          kind: "other",
          message: "OpenCode's question could no longer be answered, so its run ended.",
        },
      },
    ]);
    expect(heard.of("request").at(-1)).toMatchObject({ status: "dismissed" });
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    expect(acp.exited).toBe(true);
  });

  it.each([
    ["is only started", "c1", { status: "in_progress" }],
    ["is refused", "c1", { status: "failed" }],
    ["is another one", "c2", { status: "completed" }],
  ])("#5467: goes on waiting when a call %s", async (_, toolCallId, said) => {
    const { acp, session, heard, prompt } = await turn();
    const answered = acp.ask("session/request_permission", PERMISSION, 7);
    acp.update({ sessionUpdate: "tool_call_update", toolCallId, ...said });
    await flush();
    expect(heard.of("turn_ended")).toEqual([]);
    await session.respond({ requestId: "acp:7", answer: { optionId: "allow_once" } });
    await answered;
    acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
    prompt.answer({ stopReason: "end_turn" });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
  });

  it("#4259 #4455: names the tool call it waits to run by that call's work item, and no item when it names no call", async () => {
    const { acp, heard } = await turn();
    acp.update({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Run rm -rf build",
      kind: "execute",
      status: "pending",
    });
    void acp.ask("session/request_permission", PERMISSION, 7);
    const { toolCallId: _, ...unnamed } = PERMISSION.toolCall;
    void acp.ask("session/request_permission", { ...PERMISSION, toolCall: unnamed }, 8);
    await flush();
    const [call] = heard.of("work_item");
    expect(call).toMatchObject({ kind: "command", status: "running" });
    const [named, other] = heard.of("request");
    expect(named).toMatchObject({ id: "acp:7", itemId: call!.id });
    expect(other).toMatchObject({ id: "acp:8" });
    expect(other).not.toHaveProperty("itemId");
  });

  it("#4315: OpenCode's own Always allow is not offered, and is no answer", async () => {
    const { acp, session, heard } = await turn();
    const always = { optionId: "always", name: "Always allow", kind: "allow_always" };
    const options = [PERMISSION.options[0], always, PERMISSION.options[1]];
    void acp.ask("session/request_permission", { ...PERMISSION, options }, 7);
    await flush();
    expect(heard.of("request")).toMatchObject([
      { options: [{ id: "allow_once" }, { id: "decline" }], status: "open" },
    ]);
    await expect(
      session.respond({ requestId: "acp:7", answer: { optionId: "always" } }),
    ).rejects.toThrow("does not take that answer");
    expect(acp.answered(7)).toBe(false);
    await session.close();
  });

  const long = `echo ${"a".repeat(500)}\nrm \u202Eb.txt`;
  const at = (filePath: string, movePath?: string) => ({ filePath, relativePath: "x", movePath });
  const change = (rawInput: object, title = "edit") => ({ title, kind: "edit", rawInput });
  const command = (text: string) => ({ kind: "command", command: text });
  it.each<[string, object, string, object?]>([
    [
      "the command",
      { title: "bash", rawInput: { command: "touch made-1", description: "Makes a file" } },
      "touch made-1",
      command("touch made-1"),
    ],
    ["the whole command", { title: "bash", rawInput: { command: long } }, long, command(long)],
    [
      "the file",
      change({ filepath: "/work/a.txt", diff: "" }),
      "/work/a.txt",
      { kind: "file_change", paths: ["/work/a.txt"] },
    ],
    [
      "each file",
      change(
        { filepath: "a.txt, b.txt", files: [at("/work/a.txt"), at("/work/b.txt", "/work/c.txt")] },
        "2 files",
      ),
      "/work/a.txt, /work/b.txt → /work/c.txt",
      { kind: "file_change", paths: ["/work/a.txt", "/work/b.txt", "/work/c.txt"] },
    ],
    [
      "the whole address, on one line",
      {
        title: "webfetch",
        kind: "fetch",
        rawInput: { url: `https://example.com/\u202E${"a".repeat(500)}`, format: "text" },
      },
      `https://example.com/ ${"a".repeat(500)}`,
    ],
    [
      "the search",
      { title: "websearch", kind: "other", rawInput: { query: "tides\ntoday" } },
      "tides today",
    ],
    [
      "the title when it says none of it",
      { title: "notes_send", kind: "other", rawInput: {} },
      "notes_send",
    ],
    ...[
      [at("/work/a.txt"), at("/work/a\nb")],
      [at("/work/a.txt"), "/work/b.txt"],
    ].map((files): [string, object, string, object] => [
      "no file when one can't be shown",
      change({ files }),
      "edit",
      { kind: "file_change" },
    ]),
  ])("#5080: OpenCode's names %s", async (_, call, prompt, action) => {
    const { acp, heard } = await turn();
    const toolCall = { ...PERMISSION.toolCall, ...call };
    void acp.ask("session/request_permission", { ...PERMISSION, toolCall }, 7);
    await flush();
    const [asked] = heard.of("request");
    expect(asked).toMatchObject({ kind: "approval", prompt });
    // Never `exact`: it isn't allowed for good.
    expect(asked!.action).toEqual(action);
  });

  it("refused: the call fails, the turn goes on and finishes", async () => {
    const { acp, session, heard, prompt } = await turn();
    acp.update({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Run rm -rf build",
      kind: "execute",
      status: "pending",
    });
    const answered = acp.ask("session/request_permission", PERMISSION, 8);
    await flush();
    await session.respond({ requestId: "acp:8", answer: { optionId: "decline" } });
    expect((await answered).result).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed" });
    acp.say("I did not run it.");
    prompt.answer({ stopReason: "end_turn" });
    expect(await heard.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "finished",
    });
    expect(heard.of("work_item").at(-1)).toMatchObject({ kind: "command", status: "failed" });
  });

  it("the adapter cannot read stays visible with Decline, and waits for the person", async () => {
    const { acp, session, heard } = await turn();
    const answered = acp.ask(
      "session/request_permission",
      { sessionId: SESSION, toolCall: { title: "Do a thing" }, options: [] },
      9,
    );
    await flush();
    expect(heard.of("request")).toMatchObject([
      {
        id: "acp:9",
        kind: "question",
        prompt: "Do a thing",
        options: [{ id: "decline", label: "Decline" }],
        status: "open",
      },
    ]);
    expect(acp.answered(9)).toBe(false);
    await expect(session.respond({ requestId: "acp:9", answer: { text: "sure" } })).rejects.toThrow(
      "does not take that answer",
    );
    await session.respond({ requestId: "acp:9", answer: { optionId: "decline" } });
    expect((await answered).result).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("left open when the turn stops is dismissed, and the agent is told it was cancelled", async () => {
    const { acp, session, heard, prompt } = await turn();
    const answered = acp.ask("session/request_permission", PERMISSION, 10);
    await flush();
    const stopping = session.interruptTurn();
    expect((await answered).result).toEqual({ outcome: { outcome: "cancelled" } });
    prompt.answer({ stopReason: "cancelled" });
    await stopping;
    expect(heard.of("request").at(-1)).toMatchObject({ id: "acp:10", status: "dismissed" });
  });

  it("outside a turn is declined, and said in a notice", async () => {
    const { acp, heard, prompt } = await turn();
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    const answered = await acp.ask("session/request_permission", PERMISSION, 11);
    expect(answered.result).toEqual({ outcome: { outcome: "cancelled" } });
    expect(heard.of("request")).toEqual([]);
    expect(heard.of("notice")).toEqual([
      {
        type: "notice",
        notice: {
          kind: "warning",
          text: 'OpenCode asked something outside a turn: "Run rm -rf build". It was declined.',
        },
      },
    ]);
  });
});

const colorQuestion = {
  type: "string",
  title: "Color preference",
  description: "Which color do you prefer?",
  oneOf: [
    { const: "red", title: "Red", description: "Choose the color red" },
    { const: "blue", title: "Blue" },
  ],
  default: "red",
};
const colorCompanion = {
  type: "string",
  title: "Color preference (other)",
  description: "Type your own answer",
  minLength: 1,
};
const form = (properties: Record<string, unknown>) => ({
  mode: "form",
  sessionId: SESSION,
  message: "Questions",
  requestedSchema: { type: "object", properties },
});

// The question form's cases, carried over with the form's reading (see the credits).
describe("OpenCode's question form", () => {
  it("folds the custom-answer companion into its question", () => {
    const read = openCodeQuestions(
      form({
        q0: colorQuestion,
        q0_custom: colorCompanion,
        q1: { type: "string", title: "Notes", description: "Anything else?" },
      }),
    );
    expect(read?.questions).toEqual([
      {
        id: "q0",
        prompt: "Which color do you prefer?",
        options: [
          { id: "red", label: "Red" },
          { id: "blue", label: "Blue" },
        ],
        freeText: true,
        companion: true,
      },
      { id: "q1", prompt: "Anything else?", options: [], freeText: true, companion: false },
    ]);
    const answers: RequestAnswer[] = [{ optionId: "blue" }, { text: "Later" }];
    expect(read?.content(answers)).toEqual({ q0: "blue", q1: "Later" });
  });

  it("sends a free-form answer to the companion field", () => {
    const read = openCodeQuestions(form({ q0: colorQuestion, q0_custom: colorCompanion }));
    expect(read?.content([{ text: "green" }])).toEqual({ q0_custom: "green" });
  });

  it.each([
    ["a text-only form", { q0: { type: "string", title: "Name", description: "Who?" } }],
    [
      "a multi-select choice",
      {
        q0: {
          type: "array",
          title: "Colors",
          description: "Which colors?",
          items: { anyOf: [{ const: "red", title: "Red" }] },
        },
        q0_custom: { type: "string", description: "Add your own answer" },
      },
    ],
  ])("leaves %s to the generic card", (_, properties) => {
    expect(openCodeQuestions(form(properties))).toBeUndefined();
  });
});

describe("a question through the adapter", () => {
  it("takes the person's own words for OpenCode's choice, as its companion field", async () => {
    const { acp, session, heard } = await turn();
    const answered = acp.ask(
      "elicitation/create",
      form({ q0: colorQuestion, q0_custom: colorCompanion }),
      12,
    );
    await flush();
    expect(heard.of("request")).toMatchObject([
      {
        id: "acp:12",
        kind: "question",
        prompt: "Which color do you prefer?",
        options: [{ id: "red" }, { id: "blue" }],
        status: "open",
      },
    ]);
    await session.respond({ requestId: "acp:12", answer: { text: "green" } });
    expect((await answered).result).toEqual({ action: "accept", content: { q0_custom: "green" } });
  });

  it("tells the agent a form it could not read was cancelled when the turn ends first", async () => {
    const { acp, heard, prompt } = await turn();
    const answered = acp.ask(
      "elicitation/create",
      form({ name: { type: "string", title: "Name" } }),
      15,
    );
    await flush();
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    expect((await answered).result).toEqual({ action: "cancel" });
    expect(heard.of("request").at(-1)).toMatchObject({ id: "acp:15", status: "dismissed" });
  });

  it("asks a form of two questions as two, and answers once both are answered", async () => {
    const { acp, session } = await turn();
    const answered = acp.ask(
      "elicitation/create",
      form({
        q0: colorQuestion,
        q0_custom: colorCompanion,
        q1: { type: "string", title: "Notes" },
      }),
      13,
    );
    await flush();
    await session.respond({ requestId: "acp:13/1", answer: { optionId: "red" } });
    await flush();
    expect(acp.answered(13)).toBe(false);
    await session.respond({ requestId: "acp:13/2", answer: { text: "none" } });
    expect((await answered).result).toEqual({
      action: "accept",
      content: { q0: "red", q1: "none" },
    });
  });

  it("#5890: says which of OpenCode's questions take one of their choices alone, and an own answer to one is not taken", async () => {
    const { acp, session, heard } = await turn();
    const notes = { type: "string", title: "Notes" };
    const questions = { q0: colorQuestion, q1: colorQuestion, q1_custom: colorCompanion };
    const answered = acp.ask("elicitation/create", form({ ...questions, q2: notes }), 16);
    void acp.ask("session/request_permission", PERMISSION, 17);
    await flush();
    const marks = heard.of("request").map(({ kind, optionsOnly }) => [kind, optionsOnly]);
    expect(marks).toEqual([
      ["question", true],
      ["question", undefined],
      ["question", undefined],
      ["approval", undefined],
    ]);
    const say = (part: number, answer: RequestAnswer) =>
      session.respond({ requestId: `acp:16/${part}`, answer });
    await expect(say(1, { text: "green" })).rejects.toThrow("does not take that answer");
    await say(1, { optionId: "blue" });
    await say(2, { text: "green" });
    await say(3, { text: "none" });
    expect((await answered).result).toEqual({
      action: "accept",
      content: { q0: "blue", q1_custom: "green", q2: "none" },
    });
  });

  it("#5890: a choice is sent back as OpenCode wrote it, whatever its card shows", async () => {
    const { acp, session, heard } = await turn();
    const oneOf = [
      { const: " red ", title: " Red\n(warm) " },
      { const: "decline", title: "Decline the paint" },
    ];
    for (const [id, choice] of oneOf.entries()) {
      const question = form({ q0: { ...colorQuestion, oneOf } });
      const answered = acp.ask("elicitation/create", question, 20 + id);
      await flush();
      const { options } = heard.of("request").at(-1)!;
      expect(options.map(({ label }) => label)).toEqual(["Red (warm)", "Decline the paint"]);
      const answer = { optionId: options[id]!.id };
      await session.respond({ requestId: `acp:${20 + id}`, answer });
      expect((await answered).result).toEqual({ action: "accept", content: { q0: choice.const } });
    }
  });

  it("#5890: closing OpenCode's question ends its wait, also with choices left, and never chooses one", async () => {
    const { acp, session, heard, prompt } = await turn();
    const closed = { optionId: "decline" };
    const oneOf = [{ const: "decline", title: "Decline" }];
    for (const [id, field] of [colorQuestion, { ...colorQuestion, oneOf }].entries()) {
      const answered = acp.ask("elicitation/create", form({ q0: field }), 30 + id);
      await flush();
      await session.respond({ requestId: `acp:${30 + id}`, answer: closed });
      expect((await answered).result).toEqual({ action: "decline" });
      expect(heard.of("request").at(-1)).toMatchObject({ status: "answered" });
    }
    // Asked together, they go together: what is said to the others would never reach OpenCode.
    const three = { q0: colorQuestion, q1: colorQuestion, q2: colorQuestion };
    const answered = acp.ask("elicitation/create", form(three), 32);
    await flush();
    await session.respond({ requestId: "acp:32/1", answer: { optionId: "red" } });
    await session.respond({ requestId: "acp:32/2", answer: closed });
    expect((await answered).result).toEqual({ action: "decline" });
    const last = heard.of("request").slice(-3);
    expect(last.map(({ id, status }) => [id, status])).toEqual([
      ["acp:32/1", "answered"],
      ["acp:32/2", "answered"],
      ["acp:32/3", "dismissed"],
    ]);
    await expect(
      session.respond({ requestId: "acp:32/3", answer: { optionId: "red" } }),
    ).rejects.toThrow("no open request");
    prompt.answer({ stopReason: "end_turn" });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    await session.startTurn({ turnId: "t2", text: "next", files: [] });
    await acp.next("session/prompt");
  });

  it("shows a form it cannot read with Decline, and declines only when the person does", async () => {
    const { acp, session, heard } = await turn();
    const answered = acp.ask(
      "elicitation/create",
      form({ name: { type: "string", title: "Name" } }),
      14,
    );
    await flush();
    expect(heard.of("request")).toMatchObject([
      { id: "acp:14", prompt: "Questions", options: [{ id: "decline" }], status: "open" },
    ]);
    expect(acp.answered(14)).toBe(false);
    await session.respond({ requestId: "acp:14", answer: { optionId: "decline" } });
    expect((await answered).result).toEqual({ action: "decline" });
  });
});
