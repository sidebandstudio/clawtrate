// Kiro on the ACP adapter, against stand-ins only: a scripted agent, and a made-up program
// (`fake-kiro.mjs`) shaped as a real run of `kiro-cli acp` and `kiro-cli whoami` showed them. No
// real Kiro runs here, and nothing reads or writes a Kiro folder or sign-in.
import { chmodSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  COULD_NOT_LOOK,
  type LookInput,
  type OpenSessionInput,
  type ProgramCall,
  SignInNeededError,
} from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import type { AcpSession } from "../../src/acp/session.ts";
import { KIRO, kiroModels, kiroSignedIn } from "../../src/acp/kiro.ts";
import { acpLaunch, findAcpProgram } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { spawnProgram } from "../../src/name.ts";
import { GONE, KEPT, otherFolder } from "../other-folder.ts";
import { flush, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

const FAKE = fileURLToPath(new URL("./fake-kiro.mjs", import.meta.url));
const PATH = process.env.PATH ?? "";

/** Kiro's model setting as its V3 engine gives it. */
const MODEL_SETTING = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "auto",
  options: [
    { value: "auto", name: "Auto" },
    { value: "claude-sonnet", name: "Claude Sonnet" },
  ],
};

/** What Kiro says it can do in its handshake. */
const KIRO_CAPABILITIES = {
  loadSession: true,
  promptCapabilities: { image: true, embeddedContext: true },
  mcpCapabilities: { http: true, sse: true },
  sessionCapabilities: { list: {}, close: {}, delete: {} },
};

/** A scripted Kiro: its handshake, which names no version, and its model setting. */
function scriptedKiro(): ScriptedAcp {
  let current = "auto";
  const options = () => [{ ...MODEL_SETTING, currentValue: current }];
  return new ScriptedAcp(KIRO_CAPABILITIES)
    .on("initialize", (call) =>
      call.answer({
        protocolVersion: 1,
        agentCapabilities: KIRO_CAPABILITIES,
        authMethods: [],
      }),
    )
    .on("session/new", (call) => call.answer({ sessionId: SESSION, configOptions: options() }))
    .on("session/delete", (call) => call.answer({}))
    .on("session/set_config_option", (call) => {
      if (call.params.configId === "model") current = String(call.params.value);
      call.answer({ configOptions: options() });
    });
}

const BASE: OpenSessionInput = { cwd: "/work", instructions: "", env: {}, model: "claude-sonnet" };

async function open(acp = scriptedKiro(), input: Partial<OpenSessionInput> = {}) {
  const adapter = new AcpAdapter({
    agent: KIRO,
    version: "1.2.3",
    start: () => acp.process,
    clock: new ManualClock(),
  });
  // The ACP adapter's own session, whose settings a test reads.
  const session = (await adapter.openSession({ ...BASE, ...input })) as AcpSession;
  return { adapter, session, heard: new Heard(session), acp };
}

/** Kiro's permission request, with its four options and its consent. */
const PERMISSION = {
  sessionId: SESSION,
  toolCall: { toolCallId: "c1", title: "npm run test", status: "pending" },
  options: [
    { optionId: "accept", name: "Allow", kind: "allow_once" },
    { optionId: "always-accept", name: "Always allow", kind: "allow_always" },
    { optionId: "reject", name: "Deny", kind: "reject_once" },
    { optionId: "always-reject", name: "Always deny", kind: "reject_always" },
  ],
  _meta: { kiro: { consent: { capability: "shell", resource: "npm run test" } } },
};

describe("Kiro's own readings", () => {
  it("reads whoami as signed in only from its first line, and keeps nothing else of it", () => {
    expect(kiroSignedIn("Logged in with Builder ID\nEmail: someone@example.com\n")).toBe(true);
    expect(
      kiroSignedIn(
        "\n\u001b[1mLogged in with IAM Identity Center (https://x.example/start)\u001b[0m",
      ),
    ).toBe(true);
    // Signed out it fails; anything else it printed says nothing.
    expect(kiroSignedIn("")).toBeUndefined();
    expect(kiroSignedIn("Not logged in\n")).toBeUndefined();
    expect(kiroSignedIn("Email: someone@example.com\nLogged in with Builder ID\n")).toBeUndefined();
  });

  it("lists a session's models once each, its current one as its own", () => {
    expect(kiroModels(["auto", "claude-sonnet", "auto", " "], "auto")).toEqual([
      { id: "auto", name: "auto", isDefault: true, efforts: [], fast: false },
      { id: "claude-sonnet", name: "claude-sonnet", isDefault: false, efforts: [], fast: false },
    ]);
    expect(kiroModels(["auto"], undefined)?.[0]?.isDefault).toBe(false);
    expect(kiroModels([], "auto")).toBeUndefined();
  });

  it("starts its V3 engine, whatever the person's own setting says", () => {
    const launch = acpLaunch(KIRO, "/bin/kiro-cli", { cwd: "/work", env: { A: "1" } });
    expect(launch).toEqual({
      command: "/bin/kiro-cli",
      args: ["acp", "--agent-engine=v3"],
      cwd: "/work",
      env: { A: "1" },
    });
  });

  it("has no folder of its own to be given, so it runs on one subscription", () => {
    expect(KIRO.homeVariable).toBeUndefined();
    expect(() =>
      acpLaunch(KIRO, "/bin/kiro-cli", { cwd: "/work", env: {}, home: "/elsewhere" }),
    ).toThrow("Kiro has no setting for a folder of its own");
  });
});

describe("a Kiro session", () => {
  it("takes no permission mode: it asks as its own settings say", async () => {
    const adapter = new AcpAdapter({
      agent: KIRO,
      version: "1",
      start: () => scriptedKiro().process,
    });
    expect(adapter.capabilities()).toEqual({
      canSteer: false,
      canResumeAfterRestart: true,
      permissionModes: [],
      hasSpeedOption: false,
      ownPermissions: true,
    });
    for (const permissionMode of ["ask", "full-access"] as const)
      await expect(adapter.openSession({ ...BASE, permissionMode })).rejects.toThrow(
        `Kiro does not offer the permission mode "${permissionMode}"`,
      );
  });

  it("declares no question form and no terminal, so it is given its plain sign-in way", async () => {
    const { acp } = await open();
    expect(acp.sentOf("initialize")[0]).toMatchObject({
      params: {
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      },
    });
    const declared = (
      acp.sentOf("initialize")[0]!.params as Record<string, Record<string, unknown>>
    ).clientCapabilities!;
    expect(Object.keys(declared).sort()).toEqual(["fs", "terminal"]);
  });

  it("#6491: each prompt reports the confirmed model after opening on auto, a refusal reports nothing", async () => {
    const { session, heard, acp } = await open();
    expect(heard.of("session")[0]).toMatchObject({ model: "auto" });
    for (const turnId of ["one", "two"]) {
      await session.startTurn({ turnId, text: "hi", files: [] });
      const prompt = await acp.next("session/prompt");
      acp.say("Hi.");
      prompt.answer({ stopReason: "end_turn" });
      await heard.ended(turnId);
    }
    await session.startTurn({
      turnId: "three",
      text: "hi",
      files: [],
      choice: { model: "missing", fast: false },
    });
    expect(await heard.ended("three")).toMatchObject({ failure: { kind: "model_refused" } });
    expect(heard.of("turn_settings")).toEqual([
      { type: "turn_settings", turnId: "one", model: "claude-sonnet" },
      { type: "turn_settings", turnId: "two", model: "claude-sonnet" },
    ]);
  });

  it("reads its model setting, and sets the model chosen before the prompt", async () => {
    const { session, heard, acp } = await open();
    expect(session.settings.model).toEqual({
      route: { configId: "model" },
      current: "auto",
      values: ["auto", "claude-sonnet"],
    });
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "claude-sonnet", fast: false },
    });
    const prompt = await acp.next("session/prompt");
    expect(acp.sentOf("session/set_config_option").map((frame) => frame.params)).toEqual([
      { sessionId: SESSION, configId: "model", value: "claude-sonnet" },
    ]);
    acp.say("Hi.");
    prompt.answer({ stopReason: "end_turn" });
    expect(await heard.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "finished",
    });
  });

  it("a model setting with no category is read by Kiro's own id for it", async () => {
    const { category: _, ...byId } = MODEL_SETTING;
    const acp = scriptedKiro().on("session/new", (call) =>
      call.answer({ sessionId: SESSION, configOptions: [byId] }),
    );
    const { session } = await open(acp);
    expect(session.settings.model).toMatchObject({ route: { configId: "model" }, current: "auto" });
  });

  it("opened before its model list loaded, it waits for the model setting in an update", async () => {
    const acp = scriptedKiro().on("session/new", (call) => {
      call.answer({ sessionId: SESSION, configOptions: [] });
      // A moment later, as Kiro does once its list has loaded.
      setTimeout(
        () => acp.update({ sessionUpdate: "config_option_update", configOptions: [MODEL_SETTING] }),
        5,
      );
    });
    const { session } = await open(acp);
    expect(session.settings.model).toMatchObject({ route: { configId: "model" }, current: "auto" });
  });

  it("waits no longer than its time for a model setting that never comes", async () => {
    const clock = new ManualClock();
    const acp = scriptedKiro().on("session/new", (call) =>
      call.answer({ sessionId: SESSION, configOptions: [] }),
    );
    const adapter = new AcpAdapter({ agent: KIRO, version: "1", start: () => acp.process, clock });
    const opening = adapter.openSession(BASE) as Promise<AcpSession>;
    await flush();
    clock.pass(KIRO.modelSettingWaitMs!);
    const session = await opening;
    expect(session.settings.model).toBeUndefined();
    await session.close();
  });

  it("offers only Kiro's one-time choices for a permission, and sends the one chosen", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "test it", files: [] });
    await acp.next("session/prompt");
    const answered = acp.ask("session/request_permission", PERMISSION, 7);
    await flush();
    expect(heard.of("request")).toEqual([
      {
        type: "request",
        turnId: "t1",
        id: "acp:7",
        kind: "approval",
        prompt: "npm run test",
        options: [
          { id: "allow_once", label: "Allow once" },
          { id: "decline", label: "Don't allow" },
        ],
        status: "open",
        itemId: "t1:tool:c1",
      },
    ]);
    await expect(
      session.respond({ requestId: "acp:7", answer: { optionId: "always-accept" } }),
    ).rejects.toThrow("does not take that answer");
    await session.respond({ requestId: "acp:7", answer: { optionId: "allow_once" } });
    expect((await answered).result).toEqual({
      outcome: { outcome: "selected", optionId: "accept" },
    });
  });

  it("a permission with only persistent choices is shown with Decline, which sends cancelled", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "test it", files: [] });
    await acp.next("session/prompt");
    const persistent = PERMISSION.options.filter((option) => option.kind.endsWith("_always"));
    const answered = acp.ask(
      "session/request_permission",
      { ...PERMISSION, options: persistent },
      8,
    );
    await flush();
    expect(heard.of("request")).toMatchObject([
      { id: "acp:8", kind: "question", options: [{ id: "decline", label: "Decline" }] },
    ]);
    await session.respond({ requestId: "acp:8", answer: { optionId: "decline" } });
    expect((await answered).result).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("a question it asks anyway falls to the card with Decline", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "go", files: [] });
    await acp.next("session/prompt");
    const answered = acp.ask(
      "elicitation/create",
      {
        mode: "form",
        message: "Which region?",
        requestedSchema: {
          type: "object",
          properties: { region: { type: "string", enum: ["east", "west"] } },
        },
      },
      9,
    );
    await flush();
    expect(heard.of("request")).toMatchObject([
      { id: "acp:9", prompt: "Which region?", options: [{ id: "decline", label: "Decline" }] },
    ]);
    await session.respond({ requestId: "acp:9", answer: { optionId: "decline" } });
    expect((await answered).result).toEqual({ action: "decline" });
  });

  it("a prompt refused for want of a sign-in fails the turn as one, for the model it went out on", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "claude-sonnet", fast: false },
    });
    (await acp.next("session/prompt")).fail(-32000, "Authentication required");
    expect(await heard.ended("t1")).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: {
        kind: "auth_required",
        choice: "claude-sonnet",
        message: "Authentication required",
      },
    });
  });

  it("runs although its handshake names no version", async () => {
    const { acp } = await open();
    expect(acp.sentOf("session/new")).toHaveLength(1);
    expect(KIRO.majors).toBeUndefined();
  });
});

/**
 * An adapter on the made-up program, its look's runs kept and each session's start counted;
 * signed out when asked. With `noSession`, a session's program is never started.
 */
function onFake(signedOut = false, noSession = false) {
  chmodSync(FAKE, 0o755);
  const env = { PATH, ...(signedOut ? { FAKE_KIRO_SIGNED_OUT: "1" } : {}) };
  const runs: ProgramCall[] = [];
  let sessions = 0;
  const adapter = new AcpAdapter({
    agent: KIRO,
    version: "1",
    programPath: FAKE,
    startProgram: (call) => (runs.push(call), spawnProgram(call)),
    ...(noSession
      ? {
          start: () => {
            sessions += 1;
            throw new Error("no session is opened");
          },
        }
      : {}),
  });
  return { adapter, env, runs, sessions: () => sessions };
}

const lookOf = (env: Record<string, string>, more: Partial<LookInput> = {}): LookInput => ({
  env,
  cwd: tempDir("kiro-look-"),
  signal: new AbortController().signal,
  ...more,
});

describe("Kiro's stand-in program, run for real", () => {
  it("a look: signed in by whoami, and its models from a session it opens, deletes and closes", async () => {
    chmodSync(FAKE, 0o755);
    const adapter = new AcpAdapter({ agent: KIRO, version: "1", programPath: FAKE });
    const look = await adapter.look(lookOf({ PATH }));
    expect(look).toEqual({
      found: true,
      signedIn: true,
      models: [
        { id: "auto", name: "auto", isDefault: true, efforts: [], fast: false },
        { id: "claude-sonnet", name: "claude-sonnet", isDefault: false, efforts: [], fast: false },
      ],
    });
  });

  it("a look that keeps the list it has opens no session", async () => {
    const { adapter, env, runs, sessions } = onFake(false, true);
    const asked: unknown[] = [];
    const look = await adapter.look(
      lookOf(env, { readModels: (seen) => (asked.push(seen), false) }),
    );
    expect(look).toEqual({ found: true, signedIn: true });
    expect(asked).toEqual([{ signedIn: true }]);
    expect(runs.map((run) => run.args)).toEqual([["whoami"]]);
    expect(sessions()).toBe(0);
  });

  it("a look signed out: whoami fails, and the session it opens is refused for want of a sign-in", async () => {
    const { adapter, env } = onFake(true);
    expect(await adapter.look(lookOf(env))).toEqual({ found: true, signedIn: false });
    // Even when the engine keeps the list it has.
    expect(await adapter.look(lookOf(env, { readModels: () => false }))).toEqual({
      found: true,
      signedIn: false,
    });
  });

  it("a look deletes the empty session it opened from Kiro's own list", async () => {
    const acp = scriptedKiro();
    const adapter = new AcpAdapter({
      agent: KIRO,
      version: "1",
      programPath: FAKE,
      startProgram: () => ({
        ended: Promise.resolve({ code: 0, stdout: "Logged in with Builder ID\n" }),
        stop() {},
      }),
      start: () => acp.process,
    });
    chmodSync(FAKE, 0o755);
    const look = await adapter.look(lookOf({ PATH }));
    expect(look).toMatchObject({ found: true, signedIn: true });
    expect(acp.sentOf("session/delete").map((frame) => frame.params)).toEqual([
      { sessionId: SESSION },
    ]);
  });

  it("a look whose whoami says nothing, and whose session won't open, could not look", async () => {
    const adapter = new AcpAdapter({
      agent: KIRO,
      version: "1",
      programPath: FAKE,
      startProgram: () => ({ ended: Promise.resolve({ code: 1, stdout: "" }), stop() {} }),
      start: () => {
        const acp = scriptedKiro().on("session/new", (call) => call.fail(-32603, "broken"));
        return acp.process;
      },
    });
    chmodSync(FAKE, 0o755);
    expect(await adapter.look(lookOf({ PATH }))).toBe(COULD_NOT_LOOK);
  });

  it("a turn on the model chosen, and a permission answered with Allow", async () => {
    chmodSync(FAKE, 0o755);
    const adapter = new AcpAdapter({ agent: KIRO, version: "1", programPath: FAKE });
    const session = await adapter.openSession({
      cwd: tempDir("kiro-work-"),
      instructions: "",
      env: { PATH },
      model: "claude-sonnet",
    });
    const heard = new Heard(session);
    try {
      await session.startTurn({
        turnId: "t1",
        text: "hello",
        files: [],
        choice: { model: "claude-sonnet", fast: false },
      });
      await heard.ended("t1");
      expect(heard.of("message").at(-1)).toMatchObject({ text: "On claude-sonnet." });

      await session.startTurn({ turnId: "t2", text: "run the shell", files: [] });
      const request = await heard.nextOf("request");
      expect(request.options).toEqual([
        { id: "allow_once", label: "Allow once" },
        { id: "decline", label: "Don't allow" },
      ]);
      await session.respond({ requestId: request.id, answer: { optionId: "allow_once" } });
      expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
      expect(heard.of("message").at(-1)).toMatchObject({ text: "I ran it." });
    } finally {
      await session.close();
    }
  });

  it("a session refused for want of a sign-in fails as one, by the protocol's own code", async () => {
    const { adapter, env } = onFake(true);
    const opening = adapter.openSession({
      cwd: tempDir("kiro-work-"),
      instructions: "",
      env,
      model: "auto",
    });
    await expect(opening).rejects.toBeInstanceOf(SignInNeededError);
    await expect(opening).rejects.toThrow("Authentication required");
  });
});

describe("Kiro installed on Windows while the engine runs", () => {
  const LOCAL = "D:\\Local Data";
  const FOLDER = `${LOCAL}\\Kiro-Cli`;
  const INSTALLED = `${FOLDER}\\kiro-cli.exe`;
  /** The engine's own variables, from before the install: its PATH has no Kiro. */
  const BEFORE = { Path: "D:\\Tools", LocalAppData: LOCAL };

  /** A made-up Windows computer with only these files, whose names match in any case. */
  const windows = (...files: string[]) => ({
    platform: "win32" as const,
    exists: (path: string) => files.some((file) => file.toLowerCase() === path.toLowerCase()),
  });
  const find = (env: Record<string, string>, ...files: string[]) =>
    findAcpProgram(KIRO, env, undefined, windows(...files));

  it("#3056: with no Kiro on the PATH, the one in its installer's folder is found, whatever the letter case, drive or share", async () => {
    expect(await find(BEFORE)).toBeUndefined();
    expect(await find(BEFORE, INSTALLED)).toBe(INSTALLED);
    for (const name of ["LOCALAPPDATA", "localappdata"])
      expect(await find({ [name]: LOCAL }, INSTALLED), name).toBe(INSTALLED);
    expect(await find({ LOCALAPPDATA: LOCAL.toUpperCase() }, INSTALLED)).toBe(
      "D:\\LOCAL DATA\\Kiro-Cli\\kiro-cli.exe",
    );
    const share = "\\\\server\\people\\Sam";
    expect(await find({ LOCALAPPDATA: share }, `${share}\\Kiro-Cli\\kiro-cli.exe`)).toBe(
      `${share}\\Kiro-Cli\\kiro-cli.exe`,
    );
  });

  it("#3056: with no local app data named, the profile's own is looked in", async () => {
    const program = "E:\\Sam\\AppData\\Local\\Kiro-Cli\\kiro-cli.exe";
    for (const local of [{}, { LOCALAPPDATA: "" }, { LOCALAPPDATA: " " }])
      expect(await find({ UserProfile: "E:\\Sam", ...local }, program)).toBe(program);
    expect(await find({}, program)).toBeUndefined();
  });

  it("#3056: local app data that names no drive or share is never looked in", async () => {
    const anywhere = {
      platform: "win32" as const,
      exists: (path: string) => /Kiro-Cli/u.test(path),
    };
    for (const local of ["Local", ".", "..\\Local", "\\Local", "D:Local", "/Local"])
      expect(
        await findAcpProgram(
          KIRO,
          { USERPROFILE: "E:\\Sam", LOCALAPPDATA: local },
          undefined,
          anywhere,
        ),
        local,
      ).toBeUndefined();
    expect(await findAcpProgram(KIRO, { USERPROFILE: "Sam" }, undefined, anywhere)).toBeUndefined();
  });

  it("#3056: only the .exe at that exact place is taken", async () => {
    const others = [
      `${FOLDER}\\kiro-cli.cmd`,
      `${FOLDER}\\kiro-cli.com`,
      `${FOLDER}\\bin\\kiro-cli.exe`,
      `${LOCAL}\\kiro-cli.exe`,
      `${LOCAL}\\Programs\\Kiro-Cli\\kiro-cli.exe`,
      "C:\\Program Files\\Kiro-Cli\\kiro-cli.exe",
    ];
    expect(await find(BEFORE, ...others)).toBeUndefined();
  });

  it("#3056: a Kiro on the PATH comes first, and an explicit program never falls back", async () => {
    const first = "D:\\Tools\\kiro-cli.cmd";
    expect((await find(BEFORE, first, INSTALLED))?.toLowerCase()).toBe(first.toLowerCase());
    const missing = "D:\\Other\\kiro-cli.exe";
    expect(await findAcpProgram(KIRO, BEFORE, missing, windows(INSTALLED))).toBeUndefined();
    expect(await findAcpProgram(KIRO, BEFORE, "kiro-cli", windows(INSTALLED))).toBeUndefined();
  });

  it("#3056: no other agent is looked for there, and no other system looks there", async () => {
    const host = windows(INSTALLED, `${FOLDER}\\opencode.exe`, `${FOLDER}\\copilot.exe`);
    for (const agent of [OPENCODE, COPILOT])
      expect(await findAcpProgram(agent, BEFORE, undefined, host), agent.name).toBeUndefined();
    for (const platform of ["darwin", "linux"] as const)
      expect(
        await findAcpProgram(KIRO, { PATH: "", LOCALAPPDATA: LOCAL }, undefined, {
          ...host,
          platform,
        }),
      ).toBeUndefined();
  });
});

it.each([
  ["they ask", true],
  ["they don't", false],
] as const)(
  "#6589: Kiro holds a command that deletes another folder only as its own settings say: %s",
  async (_, asksHere) => {
    const { command, deletes, there } = otherFolder();
    // The app can't choose it: no mode, and no asking about commands alone.
    for (const permissionMode of ["ask", "full-access"] as const)
      await expect(open(scriptedKiro(), { permissionMode })).rejects.toThrow("does not offer");
    await expect(open(scriptedKiro(), { askFirst: ["shell"] })).rejects.toMatchObject({
      name: "RulesNotHeldError",
    });
    const { adapter, session, heard, acp } = await open();
    expect(adapter.capabilities()).toMatchObject({ permissionModes: [], ownPermissions: true });
    await session.startTurn({ turnId: "t1", text: "Tidy up", files: [] });
    await acp.next("session/prompt");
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
    if (outcome.optionId !== "reject") deletes();
    expect([outcome.optionId, there()]).toEqual(["reject", KEPT]);
  },
);
