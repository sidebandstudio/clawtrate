// The ACP adapter against a scripted agent: a turn's words, Stop, a resumed conversation, the
// handshake, the session's settings, and how instructions and the engine's tools reach the agent.
// Scripted only: no program and no model runs here.

import { describe, expect, it } from "vitest";
import type { MessageEvent, OpenSessionInput, TurnEndedEvent, TurnInput } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import type { AcpAgent } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { AcpSession, CANCEL_WAIT_MS } from "../../src/acp/session.ts";
import {
  CONFIG,
  flush,
  Heard,
  ManualClock,
  OPENCODE_CAPABILITIES,
  ScriptedAcp,
  SESSION,
} from "./scripted.ts";

const BASE: OpenSessionInput = { cwd: "/work", instructions: "", env: {}, model: "local/small" };

/** A turn's input that chooses `model`, and `effort` when given. */
const choose = (model: string, effort?: string): Pick<TurnInput, "files" | "choice"> => ({
  files: [],
  choice: { model, ...(effort === undefined ? {} : { effort }), fast: false },
});

/** The config options with each named setting's value changed. */
const withValues = (values: Record<string, string>, options: typeof CONFIG = CONFIG) =>
  options.map((option) =>
    option.id in values ? { ...option, currentValue: values[option.id]! } : option,
  );

async function open(acp = new ScriptedAcp(), input: Partial<OpenSessionInput> = {}) {
  const clock = new ManualClock();
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1.2.3",
    start: () => acp.process,
    clock,
  });
  const session = await adapter.openSession({ ...BASE, ...input });
  return { session, heard: new Heard(session), acp, clock };
}

const words = (heard: Heard, turnId: string) =>
  heard.of("message").filter((event) => event.turnId === turnId);

const promptText = (call: { params: Record<string, unknown> }) =>
  (call.params.prompt as { text: string }[]).map((block) => block.text).join("\n");

describe("a turn's words", () => {
  it("stream once: no copy from the end of the turn or from an update after it", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    expect(prompt.params).toMatchObject({
      sessionId: SESSION,
      prompt: [{ type: "text", text: "hi" }],
    });
    acp.say("Hel");
    acp.say("lo");
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    acp.say(" again");
    await flush();
    expect(words(heard, "t1").map(({ text, streaming }) => [text, streaming])).toEqual([
      ["Hel", true],
      ["Hello", true],
      ["Hello", false],
    ]);
    expect(new Set(words(heard, "t1").map((event) => event.id)).size).toBe(1);
    expect(heard.of("turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "finished" },
    ]);
  });

  it("are cut into a new message around a tool call, as each part of the answer", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    acp.say("Looking.");
    acp.update({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Read a.ts",
      kind: "read",
      status: "in_progress",
    });
    acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
    acp.say("Done.");
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    const finals = words(heard, "t1").filter((event) => !event.streaming);
    expect(finals.map((event) => event.text)).toEqual(["Looking.", "Done."]);
    expect(heard.of("work_item").at(-1)).toMatchObject({
      kind: "tool_call",
      status: "completed",
      title: "Read",
    });
  });

  it("#3867: come with the files a read names, kept once it completes without them, and none for another kind", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    const call = (toolCallId: string, kind: string, path: string) =>
      acp.update({
        sessionUpdate: "tool_call",
        toolCallId,
        title: `Look at ${path}`,
        kind,
        status: "in_progress",
        locations: [{ path }],
      });
    call("c1", "read", "/work/references/trip.txt");
    call("c2", "search", "/work/references/seat.txt");
    for (const toolCallId of ["c1", "c2"])
      acp.update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    const done = heard.of("work_item").filter((item) => item.status === "completed");
    expect(done.map((item) => [item.id, item.reads])).toEqual([
      ["t1:tool:c1", ["/work/references/trip.txt"]],
      ["t1:tool:c2", undefined],
    ]);
  });

  it("#4472: count a call as a read only when the agent reported it as one, whatever its title", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    acp.update({ sessionUpdate: "tool_call", toolCallId: "c1", title: "Read", kind: "other" });
    acp.update({ sessionUpdate: "tool_call", toolCallId: "c2", title: "Look", kind: "read" });
    for (const [toolCallId, path] of [
      ["c1", "/work/references/seat.txt"],
      ["c2", "/work/references/trip.txt"],
    ] as const)
      acp.update({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        locations: [{ path }],
      });
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    const done = heard.of("work_item").filter((item) => item.status === "completed");
    expect(done.map((item) => [item.id, item.reads])).toEqual([
      ["t1:tool:c1", undefined],
      ["t1:tool:c2", ["/work/references/trip.txt"]],
    ]);
  });

  /** The last of one call after each of `updates`, made as OpenCode 1.19 makes them. */
  async function callAfter(...updates: Record<string, unknown>[]) {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    updates.forEach((update, n) =>
      acp.update({
        sessionUpdate: n === 0 ? "tool_call" : "tool_call_update",
        toolCallId: "c1",
        ...update,
      }),
    );
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    return heard.of("work_item").at(-1);
  }

  it.each([
    ["grep", "search", { pattern: "TODO", path: "src" }, "TODO", "Grep", "TODO"],
    ["glob", "search", { pattern: "**/*.md" }, "notes", "Glob", "**/*.md"],
    ["webfetch", "fetch", { url: "https://a.example" }, "A page", "WebFetch", "https://a.example"],
  ])(
    "#8972: name a call of %s by what it did, never as a search of the web",
    async (name, kind, rawInput, title, shown, detail) => {
      const item = await callAfter(
        { title: name, kind, status: "pending", rawInput: {} },
        { title: name, kind, status: "in_progress", rawInput },
        { title, status: "completed", rawOutput: { output: "Ok." } },
      );
      expect(item).toMatchObject({ kind: "tool_call", status: "completed", title: shown, detail });
    },
  );

  it("#8972: keep a call that says what it asked the web as a search of the web", async () => {
    const rawInput = { query: "tide tables" };
    const search = { kind: "search", title: "tide tables" };
    const begun = { title: "Web search", kind: "search", rawInput: {} };
    expect(await callAfter({ ...begun, rawInput })).toMatchObject(search);
    expect(await callAfter(begun, { rawInput }, { status: "completed" })).toMatchObject(search);
  });

  it("#8972: show OpenCode's own search of the web as one, though it gives it no kind", async () => {
    const call = { title: "websearch", kind: "other" };
    const rawInput = { query: "tide tables", numResults: 8 };
    const updates = [
      { ...call, status: "pending", locations: [], rawInput: {} },
      { ...call, status: "in_progress", locations: [], rawInput },
      { ...call, title: 'Exa Web Search "tide tables"', status: "in_progress", rawInput },
      { title: "Exa Web Search: tide tables", status: "completed", rawOutput: { output: "Ok." } },
    ];
    for (const count of [2, 3, 4])
      expect(await callAfter(...updates.slice(0, count))).toMatchObject({
        kind: "search",
        title: "tide tables",
      });
    // Any other tool can take a query too.
    const notes = await callAfter({ title: "notes_find", kind: "other", rawInput });
    expect(notes).toMatchObject({ kind: "tool_call", title: "notes_find" });
  });

  it("#8972: go by the kind reported last, with the files named before it, and keep it through a vaguer one", async () => {
    const begun = { title: "Working", status: "pending", locations: [{ path: "/work/a.ts" }] };
    const changes = [{ path: "/work/a.ts", kind: "changed" }];
    const edit = { kind: "edit", status: "in_progress" };
    expect(await callAfter(begun, edit, { status: "completed" })).toMatchObject({
      kind: "file_change",
      status: "completed",
      changes,
    });
    expect(await callAfter(begun, edit, { kind: "other", status: "completed" })).toMatchObject({
      kind: "file_change",
      changes,
    });
    const ran = await callAfter(begun, { kind: "execute", title: "ls", status: "completed" });
    expect(ran).toMatchObject({ kind: "command", title: "ls" });
    expect(ran).not.toHaveProperty("changes");
  });

  it("#8973: say why a call failed, in the agent's words", async () => {
    const said = (text: string) => [{ type: "content", content: { type: "text", text } }];
    const failed = (kind: string, more: Record<string, unknown> = {}) =>
      callAfter(
        { title: kind, kind, status: "in_progress", locations: [{ path: "/work/a.ts" }] },
        { kind, status: "failed", content: said("File not found: /work/a.ts"), ...more },
      );
    for (const kind of ["read", "edit", "execute", "other"])
      expect(await failed(kind)).toMatchObject({
        status: "failed",
        detail: "File not found: /work/a.ts",
      });
    // A later report of its title alone leaves the reason.
    const content = said("Not allowed.");
    expect(
      await callAfter(
        { title: "Look", kind: "read", status: "failed", content },
        { title: "a.ts" },
      ),
    ).toMatchObject({ status: "failed", detail: "Not allowed." });
    // What a call that worked gave back is not shown.
    const done = await failed("other", { status: "completed" });
    expect(done).not.toHaveProperty("detail");
    // The file of a read that failed without a word is no reason.
    expect(await failed("read", { content: undefined })).not.toHaveProperty("detail");
  });

  it("#8972: show work handed to a helper as that, not as thinking", async () => {
    const rawInput = { description: "Check the links", prompt: "Look.", subagent_type: "general" };
    const helper = await callAfter(
      { title: "task", kind: "think", status: "pending", rawInput: {} },
      { title: "task", kind: "think", status: "in_progress", rawInput },
      { title: "Check the links", status: "completed" },
    );
    expect(helper).toMatchObject({
      kind: "tool_call",
      status: "completed",
      title: "Agent",
      detail: "Check the links",
    });
    const thought = await callAfter({ title: "Plan", kind: "think", rawInput: { thought: "Hm" } });
    expect(thought).toMatchObject({ kind: "thinking" });
  });

  it("are nobody's when said outside a prompt", async () => {
    const { heard, acp } = await open();
    acp.say("unprompted");
    await flush();
    expect(heard.of("message")).toEqual([]);
  });
});

describe("#5467: every message is read as words", () => {
  /** The whole text `agent`'s program is sent for `turn`, the second of its conversation. */
  const sent = async (turn: Partial<TurnInput>, agent: AcpAgent = OPENCODE, resumed = false) => {
    const acp = new ScriptedAcp();
    const adapter = new AcpAdapter({ agent, version: "1", start: () => acp.process });
    const session = await adapter.openSession({
      ...BASE,
      instructions: resumed ? "" : "You are Otto.",
      ...(resumed && { resumeSessionId: "ses_old" }),
    });
    const heard = new Heard(session);
    const turns: Partial<TurnInput>[] = resumed ? [turn] : [{ text: "hi" }, turn];
    let last = "";
    for (const [index, each] of turns.entries()) {
      const turnId = `t${index}`;
      await session.startTurn({ text: "", files: [], ...each, turnId });
      const prompt = await acp.next("session/prompt");
      last = (prompt.params.prompt as { text: string }[]).map(({ text }) => text).join("");
      prompt.answer({ stopReason: "end_turn" });
      await heard.ended(turnId);
    }
    return last;
  };
  const LEAD = "Message:\n";

  it.each([
    "/etc/hosts has a bad line",
    "/notes",
    "  /notes",
    "\n/notes",
    "\u200b/notes",
    "\ufeff/notes",
    "- a list",
    "“quoted”",
    "",
  ])("#5467: %j has a line before it", async (text) => {
    expect(await sent({ text })).toBe(`${LEAD}${text}`);
  });

  it.each(["hi there", "3 things", "Über die Notizen", "你好", "look at /etc/hosts"])(
    "#5467: %j goes as written",
    async (text) => {
      expect(await sent({ text })).toBe(text);
    },
  );

  it.each([
    ["after a note from the app", { text: "/notes", context: "<note>It is Monday.</note>" }],
    ["after the conversation so far", { text: "/notes", history: "<so-far>hi</so-far>" }],
    ["with a file", { text: "/notes", files: [{ name: "a.txt", path: "/work/a.txt" }] }],
    ["marked as a command", { text: "/notes", command: true }],
  ] as const)("#5467: so does the text of a turn %s", async (_, turn) => {
    const text = await sent(turn as Partial<TurnInput>);
    expect(text.startsWith(LEAD)).toBe(true);
    expect(text).toContain("/notes");
  });

  it.each([
    [{ text: "/notes", context: "It is Monday." }, "It is Monday.\n\n/notes"],
    [{ text: "/notes", history: "Earlier: hi" }, "Earlier: hi\n\n/notes"],
  ])(
    "#5467: words that stand before a message are the start of its text, %#",
    async (turn, text) => {
      expect(await sent(turn)).toBe(text);
    },
  );

  it("#5467: also in a conversation taken up again, and for an agent that names no way", async () => {
    expect(await sent({ text: "/notes" }, OPENCODE, true)).toBe(`${LEAD}/notes`);
    expect(KIRO.ownCommands).toBe("words");
    const { ownCommands: _way, ...silent } = OPENCODE;
    expect(await sent({ text: "/notes" }, silent as AcpAgent)).toBe(`${LEAD}/notes`);
  });

  it("#5467: an agent that says why takes a turn as written", async () => {
    const plain: AcpAgent = { ...OPENCODE, ownCommands: { asWritten: "it has none" } };
    expect(await sent({ text: "/notes" }, plain)).toBe("/notes");
  });
});

describe("Stop", () => {
  it("drains the stopped turn's last updates into it before another prompt, and drops later ones", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "first", files: [] });
    const first = await acp.next("session/prompt");
    acp.say("Working");
    acp.update({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Run tests",
      kind: "execute",
      status: "in_progress",
    });
    const stopping = session.interruptTurn();
    await flush();
    expect(acp.sentOf("session/cancel")).toEqual([
      { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: SESSION } },
    ]);
    // The agent's last words for the stopped turn, sent after the cancel and before its answer.
    acp.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed" });
    acp.say(" (cancelled)");
    // Not ended yet: another prompt cannot go out ahead of the agent's answer.
    await expect(session.startTurn({ turnId: "t2", text: "second", files: [] })).rejects.toThrow(
      "still running",
    );
    expect(acp.sentOf("session/prompt")).toHaveLength(1);
    first.answer({ stopReason: "cancelled" });
    await stopping;
    acp.say("LATE");
    await session.startTurn({ turnId: "t2", text: "second", files: [] });
    const second = await acp.next("session/prompt");
    acp.say("Second answer");
    second.answer({ stopReason: "end_turn" });
    await heard.ended("t2");

    // The tool call between them makes the last words a message of their own.
    const finals = words(heard, "t1").filter((event) => !event.streaming);
    expect(finals.map((event) => event.text)).toEqual(["Working", " (cancelled)"]);
    expect(
      heard.of("work_item").find((item) => item.turnId === "t1" && item.status === "failed"),
    ).toBeDefined();
    expect(heard.of("turn_ended")[0]).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "stopped",
    });
    expect(words(heard, "t2").map((event) => event.text)).toEqual([
      "Second answer",
      "Second answer",
    ]);
    expect(heard.events.some((event) => JSON.stringify(event).includes("LATE"))).toBe(false);
  });

  it("before the prompt is sent sends no prompt", async () => {
    const acp = new ScriptedAcp().on("session/set_config_option", undefined);
    const { session, heard } = await open(acp, { model: "local/large" });
    const starting = session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "local/large", fast: false },
    });
    const setting = await acp.next("session/set_config_option");
    const stopping = session.interruptTurn();
    setting.answer({ configOptions: CONFIG });
    await starting;
    await stopping;
    expect(acp.sentOf("session/prompt")).toEqual([]);
    expect(acp.sentOf("session/cancel")).toEqual([]);
    expect(heard.of("turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
  });

  it("ends a turn whose agent never answers after its wait, and ends its program", async () => {
    const { session, heard, acp, clock } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await acp.next("session/prompt");
    const stopping = session.interruptTurn();
    clock.pass(CANCEL_WAIT_MS);
    await stopping;
    expect(heard.of("turn_ended")).toEqual([
      { type: "turn_ended", turnId: "t1", outcome: "stopped" },
    ]);
    await flush();
    expect(acp.stops).toBe(1);
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
  });
});

describe("a resumed conversation", () => {
  /** On load the agent replays the conversation on its own id, then answers, as OpenCode does. */
  const replay = (acp: ScriptedAcp) =>
    acp.on("session/load", (call) => {
      acp.update(
        { sessionUpdate: "user_message_chunk", content: { type: "text", text: "old question" } },
        "ses_old",
      );
      acp.say("old answer", "ses_old");
      acp.update(
        { sessionUpdate: "tool_call", toolCallId: "old", title: "Old call", status: "completed" },
        "ses_old",
      );
      call.answer({ configOptions: CONFIG });
    });

  it("shows nothing said outside a prompt, its replay and late history included, and the next turn has only its own words", async () => {
    const acp = replay(new ScriptedAcp());
    // Listening from before the load, so anything the replay made would be heard.
    const session = new AcpSession(
      OPENCODE,
      { process: acp.process },
      { ...BASE, resumeSessionId: "ses_old" },
    );
    const heard = new Heard(session);
    await session.open("1.2.3");
    expect(acp.sentOf("session/load")[0]).toMatchObject({
      params: { sessionId: "ses_old", cwd: "/work", mcpServers: [] },
    });
    expect(acp.sentOf("session/new")).toEqual([]);
    expect(heard.events).toEqual([
      { type: "session", status: "starting" },
      { type: "session", status: "ready", agentSessionId: "ses_old", model: "local/small" },
    ]);
    // History that arrives late, after the load and before the prompt, is no turn's either.
    acp.say("late old answer", "ses_old");
    await flush();
    await session.startTurn({ turnId: "t1", text: "new", files: [] });
    const prompt = await acp.next("session/prompt");
    acp.say("new answer", "ses_old");
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    expect(heard.of("message").map((event) => event.text)).toEqual(["new answer", "new answer"]);
    expect(heard.of("work_item")).toEqual([]);
  });

  it("is resumed through session/resume when the agent offers that and not load", async () => {
    const { loadSession: _, ...caps } = OPENCODE_CAPABILITIES;
    const acp = new ScriptedAcp(caps).on("session/resume", (call) =>
      call.answer({ configOptions: CONFIG }),
    );
    const { heard } = await open(acp, { resumeSessionId: "ses_old" });
    expect(acp.sentOf("session/resume")).toHaveLength(1);
    expect(acp.sentOf("session/load")).toEqual([]);
    expect(heard.events[0]).toMatchObject({ status: "ready", agentSessionId: "ses_old" });
  });

  it("is refused by an agent that offers neither, never assumed", async () => {
    const acp = new ScriptedAcp({ mcpCapabilities: { http: true } });
    await expect(open(acp, { resumeSessionId: "ses_old" })).rejects.toThrow(
      "does not offer to load or resume",
    );
    expect(acp.sentOf("session/new")).toEqual([]);
    expect(acp.stops).toBe(1);
  });

  it("starts a new conversation in place of one the agent no longer has", async () => {
    const acp = new ScriptedAcp().on("session/load", (call) =>
      call.fail(-32002, "Session not found"),
    );
    const { heard } = await open(acp, { resumeSessionId: "ses_gone" });
    expect(heard.events[0]).toMatchObject({
      status: "ready",
      agentSessionId: SESSION,
      conversationGone: true,
    });
  });

  it("fails to open when loading fails otherwise", async () => {
    const acp = new ScriptedAcp().on("session/load", (call) => call.fail(-32603, "disk on fire"));
    await expect(open(acp, { resumeSessionId: "ses_old" })).rejects.toThrow("disk on fire");
    expect(acp.sentOf("session/new")).toEqual([]);
  });
});

describe("the handshake", () => {
  it.each(["session/new", "session/load", "session/resume"])(
    "#2531: sends no %s after leaving during the handshake",
    async (method) => {
      const acp = new ScriptedAcp().on("initialize", undefined);
      acp.on("session/resume", (call) => call.answer({ configOptions: CONFIG }));
      let left = false;
      const opening = open(acp, {
        ...(method === "session/new" ? {} : { resumeSessionId: SESSION }),
        beforeActing: () => {
          if (left) throw new Error("Left");
        },
      });
      const init = await acp.next("initialize");
      left = true;
      init.answer({
        protocolVersion: 1,
        agentCapabilities: { ...OPENCODE_CAPABILITIES, loadSession: method !== "session/resume" },
        agentInfo: { version: "1.19.6" },
      });
      await expect(opening).rejects.toThrow("Left");
      expect(acp.sentOf(method)).toEqual([]);
      expect(acp.stops).toBe(1);
    },
  );

  it("#2531: starts no new ACP conversation after leaving during a load", async () => {
    const acp = new ScriptedAcp().on("session/load", undefined);
    let left = false;
    const opening = open(acp, {
      resumeSessionId: SESSION,
      beforeActing: () => {
        if (left) throw new Error("Left");
      },
    });
    const load = await acp.next("session/load");
    left = true;
    load.fail(-32002, "Session not found");
    await expect(opening).rejects.toThrow("Left");
    expect(acp.sentOf("session/new")).toEqual([]);
  });

  it("asks for the version it speaks and takes the agent's answer of it", async () => {
    const { heard, acp } = await open();
    expect(acp.sentOf("initialize")[0]).toMatchObject({
      params: {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          elicitation: { form: {} },
        },
        clientInfo: { name: "clawtrate", version: "1.2.3" },
      },
    });
    expect(heard.events[0]).toMatchObject({ status: "ready" });
  });

  it.each([2, 0, "1", null])(
    "fails to open, saying so, when the agent answers version %j",
    async (version) => {
      const acp = new ScriptedAcp().on("initialize", (call) =>
        call.answer({ protocolVersion: version, agentCapabilities: OPENCODE_CAPABILITIES }),
      );
      await expect(open(acp)).rejects.toThrow(
        `OpenCode answered with ACP version ${JSON.stringify(version)}; Clawtrate speaks version 1`,
      );
      expect(acp.sentOf("session/new")).toEqual([]);
      expect(acp.stops).toBe(1);
    },
  );
});

describe("the session's settings", () => {
  it("are read from the agent's config options on a new and on a loaded conversation", async () => {
    const fresh = await open();
    expect(fresh.heard.events[0]).toMatchObject({ model: "local/small" });
    const loaded = await open(new ScriptedAcp(), { resumeSessionId: "ses_old" });
    expect(loaded.heard.events[0]).toMatchObject({ model: "local/small" });
  });

  it("set a turn's model through the agent's own model option, then send the prompt", async () => {
    const { session, acp } = await open(new ScriptedAcp(), { model: "local/large" });
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "local/large", fast: false },
    });
    expect(acp.sentOf("session/set_config_option")[0]).toMatchObject({
      params: { sessionId: SESSION, configId: "model", value: "local/large" },
    });
    await acp.next("session/prompt");
    // The same model again sets nothing.
    expect(acp.sentOf("session/set_config_option")).toHaveLength(1);
  });

  it("set the mode through the agent's own mode option", async () => {
    const { session, acp } = await open();
    await (session as unknown as { setMode(value: string): Promise<void> }).setMode("plan");
    expect(acp.sentOf("session/set_config_option")[0]).toMatchObject({
      params: { configId: "mode", value: "plan" },
    });
  });

  it("refuse a model chosen through an older agent's model list, which confirms nothing", async () => {
    const listing = () =>
      new ScriptedAcp().on("session/new", (call) =>
        call.answer({
          sessionId: SESSION,
          models: {
            currentModelId: "p/a",
            availableModels: [{ modelId: "p/a" }, { modelId: "p/b" }],
          },
        }),
      );
    const acp = listing();
    const { session, heard } = await open(acp, { model: "p/b" });
    expect(heard.events[0]).toMatchObject({ model: "p/a" });
    await session.startTurn({ turnId: "t1", text: "hi", ...choose("p/b") });
    expect(await heard.ended("t1")).toMatchObject({
      failure: {
        kind: "model_refused",
        message: "OpenCode cannot confirm a model chosen through its model list",
      },
    });
    expect(acp.sentOf("session/set_model")).toEqual([]);
    expect(acp.sentOf("session/prompt")).toEqual([]);
    await session.close();
    // A session on the model it says it runs on needs no setting.
    const again = await open(listing(), { model: "p/a" });
    await again.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await again.acp.next("session/prompt");
  });

  it("fail a turn whose model the agent offers no way to set, sending nothing", async () => {
    const acp = new ScriptedAcp().on("session/new", (call) => call.answer({ sessionId: SESSION }));
    const { session, heard } = await open(acp, { model: "p/x" });
    expect(heard.events[0]).not.toHaveProperty("model");
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "p/x", fast: false },
    });
    expect((heard.of("turn_ended")[0] as TurnEndedEvent & { failure: unknown }).failure).toEqual({
      kind: "model_refused",
      message: "OpenCode offers no model to set",
    });
    expect(acp.sent.filter((frame) => String(frame.method).startsWith("session/set"))).toEqual([]);
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("fail a turn whose model the agent refuses, in its words", async () => {
    const acp = new ScriptedAcp().on("session/set_config_option", (call) =>
      call.fail(-32602, "model local/large is unavailable"),
    );
    const { session, heard } = await open(acp, { model: "local/large" });
    await session.startTurn({ turnId: "t1", text: "hi", ...choose("local/large") });
    expect(heard.of("turn_ended")[0]).toMatchObject({
      outcome: "failed",
      failure: { kind: "model_refused", message: "model local/large is unavailable" },
    });
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });
});

const EFFORT = {
  id: "effort",
  name: "Effort",
  category: "thought_level",
  type: "select",
  currentValue: "low",
  options: [
    { value: "low", name: "Low" },
    { value: "high", name: "High" },
  ],
};

const { loadSession: _load, ...NO_LOAD } = OPENCODE_CAPABILITIES;

describe("a setting taken only when the agent confirms it", () => {
  /** The failure of a first turn on `acp`, after checking that no prompt went out. */
  async function refused(
    acp: ScriptedAcp,
    turn: Pick<TurnInput, "files" | "choice">,
    input: Partial<OpenSessionInput> = {},
  ) {
    const model = turn.choice?.model;
    const { session, heard } = await open(acp, { ...(model ? { model } : {}), ...input });
    await session.startTurn({ turnId: "t1", text: "hi", ...turn });
    const ended = await heard.ended("t1");
    expect(acp.sentOf("session/prompt")).toEqual([]);
    return (ended as TurnEndedEvent & { failure: { kind: string; message: string } }).failure;
  }

  it("#6491: a prompt keeps the effort in force when sent, even after a later update", async () => {
    const options = [...CONFIG, EFFORT];
    const acp = new ScriptedAcp()
      .on("session/new", (call) => call.answer({ sessionId: SESSION, configOptions: options }))
      .on("session/set_config_option", (call) =>
        call.answer({ configOptions: withValues({ effort: "high" }, options) }),
      );
    const { session, heard } = await open(acp);
    await session.startTurn({ turnId: "t1", text: "hi", ...choose("local/small", "high") });
    const prompt = await acp.next("session/prompt");
    acp.update({ sessionUpdate: "config_option_update", configOptions: options });
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    expect(heard.of("turn_settings")).toEqual([
      { type: "turn_settings", turnId: "t1", model: "local/small", effort: "high" },
    ]);
  });

  it("is refused when the agent's answer confirms nothing", async () => {
    const acp = new ScriptedAcp().on("session/set_config_option", (call) => call.answer({}));
    expect(await refused(acp, choose("local/large"))).toEqual({
      kind: "model_refused",
      message: 'OpenCode did not confirm the model "local/large"; it says "local/small"',
    });
  });

  it("is refused when the agent's answer says another value", async () => {
    const acp = new ScriptedAcp().on("session/set_config_option", (call) =>
      call.answer({ configOptions: CONFIG }),
    );
    expect(await refused(acp, choose("local/large"))).toEqual({
      kind: "model_refused",
      message: 'OpenCode did not confirm the model "local/large"; it says "local/small"',
    });
  });

  it("is refused, and not sent, when the agent does not list it", async () => {
    const acp = new ScriptedAcp();
    expect(await refused(acp, choose("local/huge"))).toEqual({
      kind: "model_refused",
      message: 'OpenCode does not list the model "local/huge"',
    });
    expect(acp.sentOf("session/set_config_option")).toEqual([]);
  });

  it("is refused when the model in force is no longer one the agent lists", async () => {
    const listsOnlyLarge = CONFIG.map((option) =>
      option.id === "model"
        ? { ...option, options: [{ value: "local/large", name: "Large" }] }
        : option,
    );
    const acp = new ScriptedAcp().on("session/new", (call) =>
      call.answer({ sessionId: SESSION, configOptions: listsOnlyLarge }),
    );
    expect(await refused(acp, choose("local/small"))).toEqual({
      kind: "model_refused",
      message: 'OpenCode does not list the model "local/small"',
    });
    expect(acp.sentOf("session/set_config_option")).toEqual([]);
  });

  it("takes an update that overtook the answer over the answer", async () => {
    const acp = new ScriptedAcp();
    acp.on("session/set_config_option", (call) => {
      acp.update({
        sessionUpdate: "config_option_update",
        configOptions: withValues({ model: "local/large" }),
      });
      // Older than the update: it is not read.
      call.answer({ configOptions: CONFIG });
    });
    const { session } = await open(acp, { model: "local/large" });
    await session.startTurn({ turnId: "t1", text: "hi", ...choose("local/large") });
    await acp.next("session/prompt");
  });

  it("is refused when an update that overtook the answer says another value", async () => {
    const acp = new ScriptedAcp();
    acp.on("session/set_config_option", (call) => {
      acp.update({ sessionUpdate: "config_option_update", configOptions: CONFIG });
      call.answer({ configOptions: withValues({ model: "local/large" }) });
    });
    expect(await refused(acp, choose("local/large"))).toMatchObject({ kind: "model_refused" });
  });

  it("keeps an update that came after the answer, so the next turn sets the model again", async () => {
    const acp = new ScriptedAcp();
    const { session, heard } = await open(acp, { model: "local/large" });
    await session.startTurn({ turnId: "t1", text: "hi", ...choose("local/large") });
    const first = await acp.next("session/prompt");
    acp.update({ sessionUpdate: "config_option_update", configOptions: CONFIG });
    first.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    await session.startTurn({ turnId: "t2", text: "hi", ...choose("local/large") });
    await acp.next("session/prompt");
    expect(acp.sentOf("session/set_config_option")).toHaveLength(2);
  });

  it("is refused when a later setting changes it back, as an effort that resets the model", async () => {
    const options = [...CONFIG, EFFORT];
    const acp = new ScriptedAcp()
      .on("session/new", (call) => call.answer({ sessionId: SESSION, configOptions: options }))
      .on("session/set_config_option", (call) => {
        const { configId, value } = call.params as { configId: string; value: string };
        // Choosing an effort puts this agent back on its default model.
        const reset = configId === "effort" ? { model: "local/small" } : {};
        call.answer({ configOptions: withValues({ [configId]: value, ...reset }, options) });
      });
    expect(await refused(acp, choose("local/large", "high"))).toEqual({
      kind: "model_refused",
      message: 'OpenCode did not confirm the model "local/large"; it says "local/small"',
    });
    expect(acp.sentOf("session/set_config_option")).toHaveLength(2);
  });

  const RESTORED = { resumeSessionId: "ses_old", model: "local/large", mode: "plan" };

  it.each(["session/load", "session/resume"])(
    "#6839: a model update right after %s wins over the older model in its answer",
    async (method) => {
      const acp = new ScriptedAcp(method === "session/load" ? OPENCODE_CAPABILITIES : NO_LOAD);
      acp.on(method, ({ id }) => {
        acp.send({ jsonrpc: "2.0", id, result: { configOptions: CONFIG } });
        acp.update(
          {
            sessionUpdate: "config_option_update",
            configOptions: withValues({ model: "local/large" }),
          },
          RESTORED.resumeSessionId,
        );
      });
      const { session, heard } = await open(acp, RESTORED);
      expect(heard.events[0]).toMatchObject({ model: "local/large" });
      await session.close();
    },
  );

  it.each(["session/load", "session/resume"])(
    "sets the saved mode and model again, confirmed, before the first prompt after %s",
    async (method) => {
      const acp = new ScriptedAcp(method === "session/load" ? OPENCODE_CAPABILITIES : NO_LOAD);
      // The agent forgot both and is back on its defaults.
      acp.on(method, (call) => call.answer({ configOptions: CONFIG }));
      const { session, heard } = await open(acp, RESTORED);
      expect(heard.events[0]).toMatchObject({ model: "local/small" });
      await session.startTurn({ turnId: "t1", text: "hi", files: [] });
      await acp.next("session/prompt");
      expect(acp.sentOf("session/set_config_option")).toMatchObject([
        { params: { configId: "mode", value: "plan" } },
        { params: { configId: "model", value: "local/large" } },
      ]);
    },
  );

  it.each([
    ["session/load", "mode"],
    ["session/load", "model"],
    ["session/resume", "mode"],
    ["session/resume", "model"],
  ])(
    "refuses the turn, with no prompt, when after %s the %s is not confirmed",
    async (method, unconfirmed) => {
      const acp = new ScriptedAcp(method === "session/load" ? OPENCODE_CAPABILITIES : NO_LOAD)
        .on(method, (call) => call.answer({ configOptions: CONFIG }))
        .on("session/set_config_option", (call) => {
          const { configId, value } = call.params as { configId: string; value: string };
          call.answer(
            configId === unconfirmed ? {} : { configOptions: withValues({ [configId]: value }) },
          );
        });
      const failure = await refused(acp, { files: [] }, RESTORED);
      expect(failure).toMatchObject({ kind: "model_refused" });
      expect(failure.message).toContain(`did not confirm the ${unconfirmed}`);
    },
  );

  it("is a turn's failure to answer, not a refusal, when the agent does not answer in time", async () => {
    const acp = new ScriptedAcp().on("session/set_config_option", undefined);
    const { session, heard, clock } = await open(acp, { model: "local/large" });
    const starting = session.startTurn({ turnId: "t1", text: "hi", ...choose("local/large") });
    await acp.next("session/set_config_option");
    clock.pass(30_000);
    await starting;
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "no_answer", step: "session/set_config_option" },
    });
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("keeps an older agent's model list through an update of its other settings", async () => {
    const acp = new ScriptedAcp().on("session/new", (call) =>
      call.answer({
        sessionId: SESSION,
        models: { currentModelId: "p/a", availableModels: [{ modelId: "p/a" }] },
        configOptions: [CONFIG[1]],
      }),
    );
    const { session } = await open(acp, { model: "p/a" });
    acp.update({ sessionUpdate: "config_option_update", configOptions: [CONFIG[1]] });
    await session.startTurn({ turnId: "t1", text: "hi", ...choose("p/a") });
    await acp.next("session/prompt");
  });
});

describe("a setting the agent did not confirm", () => {
  /** An agent that takes each value it is sent, and answers as `answer` says. */
  const taking = (answer: (settings: Record<string, unknown>[]) => unknown, options = CONFIG) => {
    let settings: Record<string, unknown>[] = options;
    const acp = new ScriptedAcp()
      .on("session/new", (call) => call.answer({ sessionId: SESSION, configOptions: options }))
      .on("session/set_config_option", (call) => {
        const { configId, value } = call.params;
        settings = settings.map((option) =>
          option.id === configId ? { ...option, currentValue: value } : option,
        );
        call.answer(answer(settings));
      });
    return acp;
  };

  it("is unknown after an answer that confirms nothing: the next turn sets it again before its prompt", async () => {
    let confirm = false;
    const acp = taking((settings) => (confirm ? { configOptions: settings } : {}));
    const { session, heard } = await open(acp, { model: "local/large" });
    // The agent takes local/large but says nothing of it.
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(await heard.ended("t1")).toMatchObject({ failure: { kind: "model_refused" } });
    expect(acp.sentOf("session/prompt")).toEqual([]);
    confirm = true;
    await session.startTurn({ turnId: "t2", text: "hi", files: [] });
    await acp.next("session/prompt");
    expect(acp.sentOf("session/set_config_option")).toMatchObject([
      { params: { value: "local/large" } },
      { params: { value: "local/large" } },
    ]);
    expect(acp.sentOf("session/prompt")).toHaveLength(1);
  });

  it("leaves the model unknown too after an effort it did not confirm, as an effort can move it", async () => {
    let confirmEffort = false;
    const acp = taking(
      (settings) => {
        const effort = settings.find((option) => option.id === "effort")!.currentValue;
        return effort === "high" && !confirmEffort ? {} : { configOptions: settings };
      },
      [...CONFIG, EFFORT],
    );
    const { session, heard } = await open(acp, { model: "local/large" });
    await session.startTurn({ turnId: "t1", text: "hi", ...choose("local/large", "high") });
    expect(await heard.ended("t1")).toMatchObject({ failure: { kind: "model_refused" } });
    expect(acp.sentOf("session/prompt")).toEqual([]);
    confirmEffort = true;
    await session.startTurn({ turnId: "t2", text: "hi", ...choose("local/large", "high") });
    await acp.next("session/prompt");
    const values = acp
      .sentOf("session/set_config_option")
      .map((frame) => (frame.params as { configId: string }).configId);
    // The model, confirmed in turn 1, is set and confirmed again in turn 2; that answer also
    // confirms the effort the agent took, so the effort is not written again.
    expect(values).toEqual(["model", "effort", "model"]);
  });

  it("retires the process when the agent does not answer it in time, so nothing is prompted on it", async () => {
    const acp = new ScriptedAcp().on("session/set_config_option", undefined);
    const { session, heard, clock } = await open(acp, { model: "local/large" });
    const starting = session.startTurn({ turnId: "t1", text: "hi", ...choose("local/large") });
    const late = await acp.next("session/set_config_option");
    clock.pass(30_000);
    await starting;
    expect(await heard.ended("t1")).toMatchObject({ failure: { kind: "no_answer" } });
    // Its late answer reaches no one: the process is ended (retire.test.ts has its replacement).
    late.answer({ configOptions: withValues({ model: "local/large" }) });
    expect(acp.stops).toBe(1);
    expect(heard.of("session")).toContainEqual(
      expect.objectContaining({ status: "starting", retired: true }),
    );
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });
});

describe("the bot's instructions and the engine's tools", () => {
  const toolServer = { url: "http://127.0.0.1:4791/mcp", bearerToken: "tok-secret-123" };

  it("go as an HTTP tool server the agent advertises, with its token in a header and in no event", async () => {
    const { session, heard, acp } = await open(new ScriptedAcp(), { toolServer });
    expect(acp.sentOf("session/new")[0]).toMatchObject({
      params: {
        mcpServers: [
          {
            type: "http",
            name: "clawtrate",
            url: toolServer.url,
            headers: [{ name: "Authorization", value: "Bearer tok-secret-123" }],
          },
        ],
      },
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    acp.say("the token is tok-secret-123");
    prompt.answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    expect(JSON.stringify(heard.events)).not.toContain("tok-secret-123");
    expect(heard.of("notice")).toEqual([]);
  });

  it("are said not to reach an agent that takes no HTTP tool server", async () => {
    const { mcpCapabilities: _, ...caps } = OPENCODE_CAPABILITIES;
    const { heard, acp } = await open(new ScriptedAcp(caps), { toolServer });
    expect(acp.sentOf("session/new")[0]).toMatchObject({ params: { mcpServers: [] } });
    expect(heard.of("notice")).toEqual([
      { type: "notice", notice: { kind: "tool_server_failed", name: "clawtrate" } },
    ]);
  });

  it("go again with the next prompt when the agent refused the one that carried them", async () => {
    const { session, heard, acp } = await open(new ScriptedAcp(), { instructions: "You are Pip." });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).fail(-32603, "busy");
    await heard.ended("t1");
    await session.startTurn({ turnId: "t2", text: "again", files: [] });
    expect(promptText(await acp.next("session/prompt"))).toBe(
      "Message:\n<bot-instructions>You are Pip.</bot-instructions>\nagain",
    );
  });

  it("go ahead of the first prompt of the program, marked, when the agent takes no system prompt", async () => {
    const { session, heard, acp } = await open(new ScriptedAcp(), { instructions: "You are Pip." });
    expect(acp.sentOf("session/new")[0]!.params).not.toHaveProperty("systemPrompt");
    for (const turnId of ["t1", "t2"]) {
      await session.startTurn({ turnId, text: `hi ${turnId}`, files: [] });
      const prompt = await acp.next("session/prompt");
      expect(promptText(prompt)).toBe(
        turnId === "t1"
          ? "Message:\n<bot-instructions>You are Pip.</bot-instructions>\nhi t1"
          : "hi t2",
      );
      prompt.answer({ stopReason: "end_turn" });
      await heard.ended(turnId);
    }
  });

  it("go with the session, and not in a prompt, when the agent takes a system prompt", async () => {
    const caps = { ...OPENCODE_CAPABILITIES, sessionCapabilities: { systemPrompt: {} } };
    const { session, acp } = await open(new ScriptedAcp(caps), { instructions: "You are Pip." });
    expect(acp.sentOf("session/new")[0]).toMatchObject({
      params: {
        systemPrompt: { mode: "append", content: [{ type: "text", text: "You are Pip." }] },
      },
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(promptText(await acp.next("session/prompt"))).toBe("hi");
  });
});

describe("a turn that cannot finish", () => {
  it("fails as needing a sign-in for the model it went out on, when the agent says so in its code", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).fail(-32000, "Authentication required");
    expect(await heard.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "auth_required", choice: "local/small", message: "Authentication required" },
    });
    await flush();
    expect(acp.sentOf("session/prompt")).toHaveLength(1);
  });

  it("names the model the prompt went out on, though the agent says another is current before it fails", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await acp.next("session/prompt");
    acp.update({
      sessionUpdate: "config_option_update",
      configOptions: withValues({ model: "local/large" }),
    });
    prompt.fail(-32000, "Authentication required");
    expect(await heard.ended("t1")).toMatchObject({
      failure: { kind: "auth_required", choice: "local/small" },
    });
    expect(acp.sentOf("session/prompt")).toHaveLength(1);
  });

  it("is not a sign-in failure for the same words without the protocol's code", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).fail(-32603, "Authentication required");
    expect(await heard.ended("t1")).toMatchObject({
      failure: { kind: "other", message: "Authentication required" },
    });
    expect((heard.of("turn_ended")[0] as { failure: object }).failure).not.toHaveProperty("choice");
  });

  it("fails with the provider's own words when the agent refuses untyped, and tries nothing else", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).fail(-32603, "Provider said 403: this model is not enabled");
    expect(await heard.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "other", message: "Provider said 403: this model is not enabled" },
    });
    await flush();
    expect(acp.sentOf("session/prompt")).toHaveLength(1);
    expect(acp.sent.filter((frame) => String(frame.method).startsWith("session/set"))).toEqual([]);
    expect(heard.of("limits")).toEqual([]);
  });

  it("fails when the agent refuses to go on", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).answer({ stopReason: "refusal" });
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "other", message: "OpenCode refused to go on" },
    });
  });

  it("fails when the program dies, and the session closes", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await acp.next("session/prompt");
    acp.say("partial");
    acp.exit({ status: "error", error: { code: 1 } });
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "process_ended", message: "OpenCode stopped unexpectedly" },
    });
    expect(heard.of("message").at(-1)).toMatchObject({ text: "partial", streaming: false });
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    await expect(session.startTurn({ turnId: "t2", text: "hi", files: [] })).rejects.toThrow(
      "not ready",
    );
  });

  it("fails in plain words when the program was ended for too long a line", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await acp.next("session/prompt");
    acp.exit({ status: "error", error: { code: null, signal: "SIGTERM" }, lineTooLong: true });
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: {
        kind: "process_ended",
        message: "OpenCode sent more than the engine will read in one line, and was stopped",
      },
    });
  });
});

describe("what OpenCode is not offered", () => {
  it("has no folder of its own to be given, a mode it can't hold, or steering", async () => {
    await expect(open(new ScriptedAcp(), { home: "/elsewhere" })).rejects.toThrow(
      "OpenCode has no setting for a folder of its own",
    );
    await expect(open(new ScriptedAcp(), { permissionMode: "read-only" })).rejects.toThrow(
      'does not offer the permission mode "read-only"',
    );
    const { session } = await open();
    await expect(session.steerTurn({ text: "more" })).rejects.toThrow();
  });

  it("answers a request the protocol lets it turn down with the protocol's error", async () => {
    const { acp } = await open();
    const answer = await acp.ask("fs/read_text_file", { sessionId: SESSION, path: "/etc/hosts" });
    expect(answer).toMatchObject({ error: { code: -32601 } });
  });
});

// The type is used so a refactor that renames it fails here.
export type _Message = MessageEvent;
