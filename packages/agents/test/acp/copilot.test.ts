// GitHub Copilot on the ACP adapter, against a scripted agent shaped from what Copilot 1.0.86 says
// over ACP. The real program is run in `copilot-real.test.ts`, off by default.
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { COULD_NOT_LOOK, type LookInput, type OpenSessionInput } from "../../src/index.ts";
import type { ProgramLaunch } from "../../src/adapter.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { COPILOT, copilotFailure, copilotModels } from "../../src/acp/copilot.ts";
import type { AcpAgent } from "../../src/acp/launch.ts";
import { NO_CONVERSATION, ownCommandIn, type AcpSession } from "../../src/acp/session.ts";
import { GONE, KEPT, otherFolder } from "../other-folder.ts";
import { flush, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

/** Copilot's handshake, as 1.0.86 gives it. */
const CAPABILITIES = {
  loadSession: true,
  mcpCapabilities: { http: true, sse: true },
  promptCapabilities: { image: true, audio: false, embeddedContext: true },
  sessionCapabilities: { close: {}, list: {} },
};

const MODEL_SETTING = {
  type: "select",
  id: "model",
  name: "Model",
  category: "model",
  currentValue: "gpt-5-mini",
  options: [
    { value: "gpt-5-mini", name: "GPT-5 mini" },
    { value: "claude-haiku-4.5", name: "Claude Haiku 4.5" },
  ],
};

/** Its "allow all" setting, which the adapter never sets: the mode is held by how it starts. */
const ALLOW_ALL = {
  type: "select",
  id: "allow_all",
  name: "Allow All",
  category: "permissions",
  currentValue: "off",
  options: [
    { value: "on", name: "On" },
    { value: "off", name: "Off" },
  ],
};

/** A scripted Copilot: its handshake and its session's settings. */
function scriptedCopilot(version = "1.0.86"): ScriptedAcp {
  return new ScriptedAcp(CAPABILITIES)
    .on("initialize", (call) =>
      call.answer({
        protocolVersion: 1,
        agentCapabilities: CAPABILITIES,
        agentInfo: { name: "Copilot", title: "Copilot", version },
        authMethods: [{ id: "copilot-login", name: "Log in with Copilot CLI" }],
      }),
    )
    .on("session/new", (call) =>
      call.answer({ sessionId: SESSION, configOptions: [MODEL_SETTING, ALLOW_ALL] }),
    );
}

const BASE: OpenSessionInput = { cwd: "/work", instructions: "", env: {}, model: "gpt-5-mini" };

async function open(input: Partial<OpenSessionInput> = {}, agent: AcpAgent = COPILOT) {
  const acp = scriptedCopilot();
  const launches: ProgramLaunch[] = [];
  const adapter = new AcpAdapter({
    agent,
    version: "1.2.3",
    start: (launch) => (launches.push(launch), acp.process),
    clock: new ManualClock(),
  });
  const session = (await adapter.openSession({ ...BASE, ...input })) as AcpSession;
  return { session, heard: new Heard(session), acp, launches };
}

/** Copilot's permission request, with its three options. */
const PERMISSION = {
  sessionId: SESSION,
  toolCall: { toolCallId: "c1", title: "Make a file", kind: "execute", status: "pending" },
  options: [
    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
    { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
    { optionId: "reject_once", name: "Deny", kind: "reject_once" },
  ],
};

describe("Copilot's own readings", () => {
  it("lists a session's models once each, its current one as its own", () => {
    expect(copilotModels(["gpt-5-mini", "auto", "gpt-5-mini", " "], "auto")).toEqual([
      { id: "gpt-5-mini", name: "gpt-5-mini", isDefault: false, efforts: [], fast: false },
      { id: "auto", name: "auto", isDefault: true, efforts: [], fast: false },
    ]);
    expect(copilotModels([], "auto")).toBeUndefined();
  });

  it("reads a command at the start of a turn's text, whatever its case and the space before it", () => {
    expect(ownCommandIn("/allow-all")).toBe("allow-all");
    expect(ownCommandIn("  /YOLO now")).toBe("yolo");
    expect(ownCommandIn("\n/permissions allow-all")).toBe("permissions");
    expect(ownCommandIn("/tmp/notes.txt is broken")).toBeUndefined();
    expect(ownCommandIn("please /allow-all")).toBeUndefined();
    expect(ownCommandIn("/")).toBeUndefined();
  });

  // Copilot 1.0.86 trims exactly these ahead of a command, and runs it (copilot-real.test.ts):
  // each one is read as space here, whatever the pattern is written as.
  it.each([
    0x9, 0xa, 0xb, 0xc, 0xd, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005,
    0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
  ])("reads a command behind code point %i, which Copilot trims", (point) => {
    const space = String.fromCodePoint(point);
    expect(ownCommandIn(`${space}/allow-all`)).toBe("allow-all");
    expect(ownCommandIn(`${space}${space}/yolo`)).toBe("yolo");
    expect(ownCommandIn(`/allow-all${space}on`)).toBe("allow-all");
  });

  // Copilot keeps these, so a "/" behind them is words to it, and goes as written.
  it.each([0x85, 0x180e, 0x200b, 0x200c, 0x200d, 0x2060, 0xad, 0x61c, 0x200e, 0x200f])(
    "reads no command behind code point %i, which Copilot keeps",
    (point) => {
      expect(ownCommandIn(`${String.fromCodePoint(point)}/allow-all`)).toBeUndefined();
    },
  );

  it("reads no command on a later line, which Copilot reads as words", () => {
    expect(ownCommandIn("hi\n/allow-all")).toBeUndefined();
    expect(ownCommandIn("hi\n/allow-all\nthere")).toBeUndefined();
  });
});

describe("a Copilot session", () => {
  it("offers asks-first and full access, held by how it starts", () => {
    const adapter = new AcpAdapter({ agent: COPILOT, version: "1" });
    expect(adapter.capabilities()).toEqual({
      canSteer: false,
      canResumeAfterRestart: true,
      permissionModes: ["ask", "full-access"],
      hasSpeedOption: false,
    });
  });

  it("starts as an ACP agent; asking first turns off a variable that would allow everything", async () => {
    const { launches } = await open({ permissionMode: "ask", env: { COPILOT_ALLOW_ALL: "true" } });
    expect(launches[0]).toMatchObject({
      command: "copilot",
      args: ["--acp", "--stdio"],
      env: { COPILOT_ALLOW_ALL: "false" },
    });
  });

  it("starts with --allow-all at full access", async () => {
    const { launches } = await open({ permissionMode: "full-access" });
    expect(launches[0]!.args).toEqual(["--acp", "--stdio", "--allow-all"]);
  });

  it("starts as its own settings say with no mode given", async () => {
    const { launches } = await open({ env: { A: "1" } });
    expect(launches[0]).toMatchObject({ args: ["--acp", "--stdio"], env: { A: "1" } });
  });

  it("refuses a mode it doesn't offer, starting nothing", async () => {
    const adapter = new AcpAdapter({
      agent: COPILOT,
      version: "1",
      start: () => {
        throw new Error("nothing is started");
      },
    });
    await expect(adapter.openSession({ ...BASE, permissionMode: "read-only" })).rejects.toThrow(
      'GitHub Copilot does not offer the permission mode "read-only"',
    );
  });

  it("offers only the one-time choices for a permission", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "Make a file", files: [] });
    await acp.next("session/prompt");
    const answered = acp.ask("session/request_permission", PERMISSION, 7);
    await flush();
    expect(heard.of("request")).toMatchObject([
      {
        id: "acp:7",
        kind: "approval",
        options: [
          { id: "allow_once", label: "Allow once" },
          { id: "decline", label: "Don't allow" },
        ],
      },
    ]);
    await expect(
      session.respond({ requestId: "acp:7", answer: { optionId: "allow_always" } }),
    ).rejects.toThrow("does not take that answer");
    await session.respond({ requestId: "acp:7", answer: { optionId: "decline" } });
    expect((await answered).result).toEqual({
      outcome: { outcome: "selected", optionId: "reject_once" },
    });
  });

  it.each(["/allow-all", "  /YOLO", "/autopilot on", "/compact"])(
    "sends nothing for %j, which would run one of its own commands",
    async (text) => {
      const { session, heard, acp } = await open();
      await session.startTurn({ turnId: "t1", text, files: [] });
      const command = ownCommandIn(text)!;
      expect(await heard.ended("t1")).toEqual({
        type: "turn_ended",
        turnId: "t1",
        outcome: "failed",
        failure: {
          kind: "other",
          message: `GitHub Copilot would run "/${command}" as one of its own commands, which a bot here doesn't run. Nothing was sent.`,
        },
      });
      expect(acp.sentOf("session/prompt")).toEqual([]);
      expect(acp.sentOf("session/set_config_option")).toEqual([]);
    },
  );

  it("sends a command it names as harmless, and words that only mention one", async () => {
    const named: AcpAgent = { ...COPILOT, ownCommands: { only: ["compact"] } };
    for (const [agent, text] of [
      [named, "/Compact"],
      [COPILOT, "/tmp/notes.txt is broken"],
      [COPILOT, "Don't run /allow-all"],
    ] as const) {
      const { session, acp } = await open({}, agent);
      await session.startTurn({ turnId: "t1", text, files: [] });
      expect((await acp.next("session/prompt")).params.prompt).toEqual([{ type: "text", text }]);
    }
  });

  it("is not run on a Copilot that reports another major version", async () => {
    const acp = scriptedCopilot("2.0.0");
    const adapter = new AcpAdapter({ agent: COPILOT, version: "1", start: () => acp.process });
    await expect(adapter.openSession(BASE)).rejects.toThrow(
      "This bot can't run on GitHub Copilot 2 yet. Let this bot run on something else.",
    );
  });
});

/** Copilot's own event of an error, as 1.0.114 is reported to send it over ACP. */
const QUOTA = "You have exceeded your monthly quota (Request ID: made-up)";
const sessionError = (data: object, more: object = {}, sessionId = SESSION) => ({
  jsonrpc: "2.0",
  method: "github.com/copilot/sessionEvent",
  params: { sessionId, type: "session.error", data, ...more },
});
const USED_UP = {
  errorType: "quota",
  errorCode: "quota_exceeded",
  statusCode: 402,
  message: QUOTA,
};

describe("a Copilot plan that is used up", () => {
  const asked = async () => {
    const all = await open();
    await all.session.startTurn({ turnId: "t1", text: "Plan the menu", files: [] });
    const prompt = await all.acp.next("session/prompt");
    const said = () => all.heard.of("message").at(-1)?.text;
    const end = (stopReason = "end_turn") => {
      // At once, so that what a test sends right after it is read together with it.
      all.acp.send({ jsonrpc: "2.0", id: prompt.id, result: { stopReason } });
      return all.heard.ended("t1");
    };
    return { ...all, said, end, id: prompt.id };
  };
  const LIMIT = { outcome: "failed", failure: { kind: "usage_limit", message: QUOTA } };

  it("#3061: the handshake asks for Copilot's own event of an error, and no other agent's does", async () => {
    const asks = async (agent: AcpAgent) => {
      const { acp } = await open({}, agent);
      return acp.sentOf("initialize").map(({ params }) => params);
    };
    expect(await asks(COPILOT)).toMatchObject([
      {
        clientCapabilities: { _meta: { "github.com/copilot": { events: ["session.error"] } } },
      },
    ]);
    const { failureEvent: _, ...without } = COPILOT;
    const [params] = await asks(without);
    expect(params).toHaveProperty("clientCapabilities");
    expect(params).not.toHaveProperty("clientCapabilities._meta");
  });

  it("#3061: the run ends at a usage limit, and the refusal isn't the bot's reply", async () => {
    const { acp, heard, end } = await asked();
    acp.send(sessionError(USED_UP));
    acp.say(`Error: ${QUOTA}`);
    acp.update({ sessionUpdate: "usage_update", used: 1, size: 2 });
    expect(await end()).toMatchObject(LIMIT);
    expect(heard.of("message")).toEqual([]);
  });

  it("#3061: what the bot said before that stays", async () => {
    const { acp, said, end } = await asked();
    acp.say("Soup first.");
    acp.send(sessionError(USED_UP));
    acp.say(`Error: ${QUOTA}`);
    expect(await end()).toMatchObject(LIMIT);
    expect(said()).toBe("Soup first.");
  });

  it("#3061: a refusal with no words, or with none in the reply, is one too", async () => {
    const { message: _, ...wordless } = USED_UP;
    for (const data of [USED_UP, wordless]) {
      const { acp, end } = await asked();
      acp.send(sessionError(data));
      expect(await end()).toMatchObject({ outcome: "failed", failure: { kind: "usage_limit" } });
    }
  });

  it.each<[string, object[]]>([
    ["the same words with no event", []],
    ["another kind of error", [sessionError({ ...USED_UP, errorType: "query" })]],
    ["a helper's error", [sessionError(USED_UP, { agentId: "helper" })]],
    ["an error of another conversation", [sessionError(USED_UP, {}, "ses_other")]],
    ["another event of Copilot's", [sessionError(USED_UP, { type: "session.warning" })]],
  ])("#3061: %s is no usage limit, and the words are the reply", async (_, frames) => {
    const { acp, said, end } = await asked();
    for (const frame of frames) acp.send(frame);
    acp.say(`Error: ${QUOTA}`);
    expect(await end()).toMatchObject({ outcome: "finished" });
    expect(said()).toBe(`Error: ${QUOTA}`);
  });

  it("#3061: a run that goes on after the error is no usage limit, and all its words stay", async () => {
    const { acp, said, end } = await asked();
    acp.send(sessionError(USED_UP));
    acp.say(`Error: ${QUOTA}`);
    acp.say(" Here is the menu.");
    expect(await end()).toMatchObject({ outcome: "finished" });
    expect(said()).toBe(`Error: ${QUOTA} Here is the menu.`);
  });

  it.each<[string, (acp: ScriptedAcp, id: number | string) => void]>([
    [
      "the stop reason refusal",
      (acp, id) => acp.send({ jsonrpc: "2.0", id, result: { stopReason: "refusal" } }),
    ],
    [
      "an error",
      (acp, id) => acp.send({ jsonrpc: "2.0", id, error: { code: -32603, message: "broke" } }),
    ],
    ["the end of its program", (acp) => acp.exit({ status: "success" })],
  ])("#3061: a run that ends with %s after it is at a usage limit too", async (_, ends) => {
    const { acp, heard, id } = await asked();
    acp.send(sessionError(USED_UP));
    acp.say(`Error: ${QUOTA}`);
    ends(acp, id);
    expect(await heard.ended("t1")).toMatchObject(LIMIT);
    expect(heard.of("message")).toEqual([]);
  });

  const refusal = { type: "text", text: `Error: ${QUOTA}` };
  const REFUSED = { sessionUpdate: "agent_message_chunk", content: refusal };
  it.each<[string, "event" | "words" | undefined]>([
    ["the event and the refusal", "event"],
    ["the refusal", "words"],
    ["nothing", undefined],
  ])(
    "#3061: with %s read behind the answer, it is one too, whatever else comes there",
    async (_, from) => {
      const { acp, heard, said, end } = await asked();
      const event = () => acp.send(sessionError(USED_UP));
      if (from !== "event") event();
      if (from === undefined) acp.update(REFUSED);
      const ended = end();
      if (from === "event") event();
      if (from !== undefined) acp.update(REFUSED);
      acp.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Hm" } });
      acp.update({ ...PERMISSION.toolCall, sessionUpdate: "tool_call" });
      acp.say("Bye.");
      expect(await ended).toMatchObject(LIMIT);
      expect(said()).toBe("Bye.");
      expect(heard.of("work_item")).toEqual([]);
    },
  );

  it.each(["cancelled", "end_turn"])(
    "#3061: a stopped run that ends with %s stays stopped, and the next one isn't at the limit",
    async (reason) => {
      const { acp, session, heard, end } = await asked();
      acp.send(sessionError(USED_UP));
      void session.interruptTurn();
      expect(await end(reason)).toMatchObject({ outcome: "stopped" });
      // Once more too late, while the next message is on its way out.
      const next = session.startTurn({ turnId: "t2", text: "Again", files: [] });
      acp.send(sessionError(USED_UP));
      await next;
      (await acp.next("session/prompt")).answer({ stopReason: "end_turn" });
      expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
    },
  );

  it("#3061: only an error of the kind Copilot calls quota is one", () => {
    const read = (data: unknown) => copilotFailure({ type: "session.error", data });
    expect(read(USED_UP)).toEqual({ failure: LIMIT.failure, echo: `Error: ${QUOTA}` });
    for (const errorType of ["rate_limit", "authentication", "query", undefined])
      expect(read({ ...USED_UP, errorType })).toBeUndefined();
    expect(read(undefined)).toBeUndefined();
    expect(read({ errorType: "quota" })).toEqual({ failure: { kind: "usage_limit" } });
  });
});

describe("a look at Copilot", () => {
  /** An adapter on a scripted Copilot whose load of a made-up conversation answers `load`. */
  function looking(load: (call: Parameters<Parameters<ScriptedAcp["on"]>[1] & {}>[0]) => void) {
    const started: ScriptedAcp[] = [];
    const adapter = new AcpAdapter({
      agent: COPILOT,
      version: "1",
      // Any program that is there: the scripted one stands in for it.
      programPath: process.execPath,
      start: () => {
        const acp = scriptedCopilot().on("session/load", load);
        started.push(acp);
        return acp.process;
      },
    });
    return { adapter, started };
  }

  const lookOf = (more: Partial<LookInput> = {}): LookInput => ({
    env: {},
    cwd: tempDir("copilot-look-"),
    signal: new AbortController().signal,
    ...more,
  });

  it("signed out: loading a made-up conversation is refused for want of a sign-in; nothing opens", async () => {
    const { adapter, started } = looking((call) => call.fail(-32000, "Authentication required"));
    expect(await adapter.look(lookOf())).toEqual({ found: true, signedIn: false });
    expect(started).toHaveLength(1);
    expect(started[0]!.sentOf("session/load")[0]!.params).toMatchObject({
      sessionId: NO_CONVERSATION,
      mcpServers: [],
    });
    expect(started[0]!.sentOf("session/new")).toEqual([]);
    expect(started[0]!.exited).toBe(true);
  });

  it("signed in: not found, and with the list kept no session is opened", async () => {
    const { adapter, started } = looking((call) => call.fail(-32002, "Resource not found"));
    const asked: unknown[] = [];
    const look = await adapter.look(lookOf({ readModels: (seen) => (asked.push(seen), false) }));
    expect(look).toEqual({ found: true, signedIn: true });
    expect(asked).toEqual([{ signedIn: true }]);
    expect(started.flatMap((acp) => acp.sentOf("session/new"))).toEqual([]);
  });

  it("signed in, reading models: one session lists them, its current one as Copilot's own", async () => {
    const { adapter, started } = looking((call) => call.fail(-32002, "Resource not found"));
    expect(await adapter.look(lookOf())).toEqual({
      found: true,
      signedIn: true,
      models: [
        { id: "gpt-5-mini", name: "gpt-5-mini", isDefault: true, efforts: [], fast: false },
        {
          id: "claude-haiku-4.5",
          name: "claude-haiku-4.5",
          isDefault: false,
          efforts: [],
          fast: false,
        },
      ],
    });
    expect(started.flatMap((acp) => acp.sentOf("session/prompt"))).toEqual([]);
    expect(started.every((acp) => acp.exited)).toBe(true);
  });

  it("an answer that says neither, and a session that won't open, could not look", async () => {
    const started: ScriptedAcp[] = [];
    const adapter = new AcpAdapter({
      agent: COPILOT,
      version: "1",
      programPath: process.execPath,
      start: () => {
        const acp = scriptedCopilot()
          .on("session/load", (call) => call.fail(-32603, "broken"))
          .on("session/new", (call) => call.fail(-32603, "broken"));
        started.push(acp);
        return acp.process;
      },
    });
    expect(await adapter.look(lookOf())).toBe(COULD_NOT_LOOK);
  });
});

it.each([
  ["with full access", "full-access", false],
  ["asking before changes", "ask", true],
] as const)(
  "#6589: Copilot holds a command that deletes another folder until the person answers: %s",
  async (_, permissionMode, holds) => {
    const { command, deletes, there } = otherFolder();
    // It can't be made to ask about commands alone.
    await expect(open({ permissionMode, askFirst: ["shell"] })).rejects.toMatchObject({
      name: "RulesNotHeldError",
    });
    const { session, heard, acp, launches } = await open({ permissionMode });
    await session.startTurn({ turnId: "t1", text: "Tidy up", files: [] });
    await acp.next("session/prompt");
    const asksHere = !launches[0]!.args.includes("--allow-all");
    expect(asksHere).toBe(holds);
    if (!asksHere) {
      deletes();
      await flush();
      expect([heard.of("request"), there()]).toEqual([[], GONE]);
      return;
    }
    const toolCall = { ...PERMISSION.toolCall, title: command };
    const answered = acp.ask("session/request_permission", { ...PERMISSION, toolCall }, 7);
    await flush();
    expect(heard.of("request")).toMatchObject([
      { id: "acp:7", kind: "approval", status: "open", prompt: command },
    ]);
    expect([acp.answered(7), there()]).toEqual([false, KEPT]);
    await session.respond({ requestId: "acp:7", answer: { optionId: "decline" } });
    const { outcome } = (await answered).result as { outcome: { optionId?: string } };
    if (outcome.optionId !== "reject_once") deletes();
    expect([outcome.optionId, there()]).toEqual(["reject_once", KEPT]);
  },
);
