// Antigravity on the ACP adapter, against stand-ins only: a scripted agent, and a made-up program
// (`fake-antigravity.mjs`) shaped as Antigravity's own documentation describes `agy acp`, `agy login
// --status` and `agy --version`. No real Antigravity runs here, and nothing reads or writes an
// Antigravity folder or sign-in.
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  type LookInput,
  type OpenSessionInput,
  type ProgramCall,
  ProgramNeedsError,
  ProgramNotFoundError,
  SignInNeededError,
} from "../../src/index.ts";
import type { ProgramLaunch } from "../../src/adapter.ts";
import { AcpAdapter, type AcpAdapterOptions } from "../../src/acp/adapter.ts";
import { ANTIGRAVITY, antigravityModels, antigravityVersion } from "../../src/acp/antigravity.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import { acpLaunch, findAcpProgram } from "../../src/acp/launch.ts";
import { isFrom } from "../../src/acp/protocol.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import type { AcpSession } from "../../src/acp/session.ts";
import { spawnProgram } from "../../src/name.ts";
import { loadedAs } from "../../src/settings-files.ts";
import { flush, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

const FAKE = fileURLToPath(new URL("./fake-antigravity.mjs", import.meta.url));
const PATH = process.env.PATH ?? "";
const NAME = "Antigravity ACP Server";

/** What Antigravity says it can do in its handshake, as its documentation describes it. */
const CAPABILITIES = {
  loadSession: true,
  promptCapabilities: { image: true, audio: true, embeddedContext: true },
  mcpCapabilities: { http: true },
  sessionCapabilities: { list: {}, resume: {}, fork: {}, close: {} },
};

/** The modes its documentation lists, in its order. */
const MODES = ["default", "accept-edits", "auto", "plan"];

/** A setting as Antigravity's documentation names it: by its id alone, with no category. */
const select = (id: string, values: readonly string[], currentValue: string) => ({
  id,
  name: id,
  type: "select",
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});

/**
 * A scripted Antigravity: its handshake under `name` (null: none), and a session whose model,
 * thinking level and mode (`modes`, starting in "auto") are options it keeps as they are set.
 */
function scriptedAntigravity(name: string | null = NAME, modes = MODES): ScriptedAcp {
  const current: Record<string, string> = {
    model: "gemini-neon",
    thought_level: "high",
    mode: "auto",
  };
  const options = () => [
    select("model", ["gemini-neon", "gemini-helium"], current.model!),
    select("thought_level", ["low", "medium", "high"], current.thought_level!),
    select("mode", modes, current.mode!),
  ];
  return new ScriptedAcp(CAPABILITIES)
    .on("initialize", (call) =>
      call.answer({
        protocolVersion: 1,
        agentCapabilities: CAPABILITIES,
        ...(name === null ? {} : { agentInfo: { name } }),
        authMethods: [],
      }),
    )
    .on("session/new", (call) => call.answer({ sessionId: SESSION, configOptions: options() }))
    .on("session/set_config_option", (call) => {
      const { configId, value } = call.params;
      if (typeof configId === "string" && Object.hasOwn(current, configId))
        current[configId] = String(value);
      call.answer({ configOptions: options() });
    });
}

const BASE: OpenSessionInput = { cwd: "/work", instructions: "", env: {}, model: "gemini-neon" };

async function open(input: Partial<OpenSessionInput> = {}, acp = scriptedAntigravity()) {
  const launches: ProgramLaunch[] = [];
  const adapter = new AcpAdapter({
    agent: ANTIGRAVITY,
    version: "1.2.3",
    start: (launch) => (launches.push(launch), acp.process),
    clock: new ManualClock(),
  });
  // The ACP adapter's own session, whose settings a test reads.
  const session = (await adapter.openSession({ ...BASE, ...input })) as AcpSession;
  return { session, heard: new Heard(session), acp, launches };
}

/** A prompt sent and answered, its turn ended. */
async function answered({ session, heard, acp }: Awaited<ReturnType<typeof open>>, turnId: string) {
  await session.startTurn({ turnId, text: "hi", files: [] });
  (await acp.next("session/prompt")).answer({ stopReason: "end_turn" });
  return heard.ended(turnId);
}

/** Antigravity's permission request: Allow and Deny, and a lasting choice it may add. */
const PERMISSION = {
  sessionId: SESSION,
  toolCall: { toolCallId: "c1", title: "npm run test", status: "pending" },
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "always", name: "Always allow", kind: "allow_always" },
    { optionId: "deny", name: "Deny", kind: "reject_once" },
  ],
};

describe("Antigravity's own readings", () => {
  it("#6989: reads its version from the one line it prints, with or without its name before it", () => {
    for (const said of [
      "1.6.4\n",
      "  1.6.4  \r\n\n",
      "v1.6.4",
      "agy 1.6.4",
      "agy version 1.6.4",
      "Antigravity CLI v1.6.4 (4f2c1e0)",
      "Google Antigravity version: 1.6.4",
      "\u001b[1m1.6.4\u001b[0m\n",
    ])
      expect(antigravityVersion(said), said).toBe("1.6.4");
  });

  it("#6989: a version keeps what follows a dash, and comes before the release it leads to", () => {
    expect(antigravityVersion("1.6.4-beta.2\n")).toBe("1.6.4-beta.2");
    expect(antigravityVersion("agy 1.6.4-rc.1")).toBe("1.6.4-rc.1");
    expect(antigravityVersion("1.6.4-1")).toBe("1.6.4-1");
    expect(antigravityVersion("1.6.4-4620199824064512")).toBe("1.6.4-4620199824064512");
    expect(antigravityVersion("1.6.4+build.7")).toBe("1.6.4");
    // Whether a pre-release, a build or a machine follows the dash can't be told: each comes first.
    for (const version of ["1.6.4-beta.2", "1.6.4-1", "1.6.4-experimental", "1.6.4-linux-x64"])
      expect(isFrom(version, ANTIGRAVITY.from!.runs), version).toBe(false);
    expect(isFrom("1.6.5-beta.2", ANTIGRAVITY.from!.runs)).toBe(true);
    expect(isFrom("1.6.4", ANTIGRAVITY.from!.runs)).toBe(true);
    expect(isFrom("1.6.4+build.7", ANTIGRAVITY.from!.runs)).toBe(true);
    // A first version with a dash of its own is met by another with one.
    expect(isFrom("1.6.4-rc.2", "1.6.4-rc.1")).toBe(true);
  });

  it("#6989: reads no version from an editor's launcher of the same name, or from anything else", () => {
    // An editor's launcher: its version, its commit and its machine, each on a line.
    const launcher = "1.104.0\n6c4a5d2e8b9f0a1c3d5e7f9b2a4c6e8d0f1a3b5c\nx64\n";
    for (const said of [
      launcher,
      "",
      "\n",
      "Usage: agy [options] [command]\n",
      "code 1.6.4",
      "Visual Studio Code 1.6.4",
      "1.6",
      "agy\n1.6.4",
      "1.6.4\n1.6.5",
    ])
      expect(antigravityVersion(said), JSON.stringify(said)).toBeUndefined();
  });

  it("#6989: lists a session's models once each, its current one as its own", () => {
    expect(
      antigravityModels(["gemini-neon", "gemini-helium", "gemini-neon", " "], "gemini-neon"),
    ).toEqual([
      { id: "gemini-neon", name: "gemini-neon", isDefault: true, efforts: [], fast: false },
      { id: "gemini-helium", name: "gemini-helium", isDefault: false, efforts: [], fast: false },
    ]);
    expect(antigravityModels(["gemini-neon"], undefined)?.[0]?.isDefault).toBe(false);
    expect(antigravityModels([], "gemini-neon")).toBeUndefined();
  });

  it("#6989: starts as `agy acp` alone, and never with permissions skipped", () => {
    expect(acpLaunch(ANTIGRAVITY, "/bin/agy", { cwd: "/work", env: { A: "1" } })).toEqual({
      command: "/bin/agy",
      args: ["acp"],
      cwd: "/work",
      env: { A: "1" },
    });
    // No permission mode adds an argument.
    expect(ANTIGRAVITY.modeLaunch).toBeUndefined();
  });

  it("#6989: has no folder of its own to be given, so it runs on one subscription", () => {
    expect(ANTIGRAVITY.homeVariable).toBeUndefined();
    expect(() =>
      acpLaunch(ANTIGRAVITY, "/bin/agy", { cwd: "/work", env: {}, home: "/elsewhere" }),
    ).toThrow("Antigravity has no setting for a folder of its own");
  });

  it("#6989: tells apart what it loads from a bot's folder: instructions, skills, and what lets it do more unasked", () => {
    for (const path of [
      "AGENTS.md",
      "GEMINI.md",
      ".agents/AGENTS.md",
      ".agents/GEMINI.md",
      ".agents/rules/style.md",
      ".agents/rules.json",
      ".agent/rules/style.md",
      "_agents/rules/style.md",
    ])
      expect(loadedAs(path), path).toEqual({ what: "instructions" });
    for (const folder of [".agents", ".agent", "_agents", "_agent"])
      expect(loadedAs(`${folder}/skills/notes/SKILL.md`), folder).toEqual({
        what: "skill",
        name: "notes",
      });
    // Hooks and tool servers run code, plugins bring both, and a workflow can run its commands.
    for (const path of [
      ".agents/hooks.json",
      ".agents/mcp_config.json",
      ".agents/plugins.json",
      ".agents/workflows.json",
      ".agents/plugins/tides/plugin.json",
      "_agent/hooks.json",
      ".gemini/config.json",
      ".gemini/settings.json",
    ])
      expect(loadedAs(path), path).toEqual({ what: "allowed" });
    for (const path of ["agents/hooks.json", "notes/GEMINI.md", "gemini/config.json"])
      expect(loadedAs(path), path).toBeUndefined();
  });

  it("#6989: answers no message from Slack or Discord, and starts no sign-in of its own", () => {
    expect(ANTIGRAVITY.ask).toBeUndefined();
    expect(new AcpAdapter({ agent: ANTIGRAVITY, version: "1" }).askOnce).toBeUndefined();
    expect(ANTIGRAVITY.signIn).toBeUndefined();
    expect(ANTIGRAVITY.deviceSignIn).toBeUndefined();
  });
});

describe("an Antigravity session", () => {
  it("#6989: offers asking first and full access, with no steering and no faster mode", () => {
    const adapter = new AcpAdapter({ agent: ANTIGRAVITY, version: "1" });
    expect(adapter.capabilities()).toEqual({
      canSteer: false,
      canResumeAfterRestart: true,
      permissionModes: ["ask", "full-access"],
      hasSpeedOption: false,
    });
  });

  it("#6989: starts as `agy acp` whatever the permission mode, and refuses one it doesn't offer", async () => {
    for (const permissionMode of [undefined, "ask", "full-access"] as const) {
      const { launches } = await open(permissionMode === undefined ? {} : { permissionMode });
      expect(launches.map((launch) => launch.args)).toEqual([["acp"]]);
    }
    const adapter = new AcpAdapter({
      agent: ANTIGRAVITY,
      version: "1",
      start: () => {
        throw new Error("nothing is started");
      },
    });
    await expect(adapter.openSession({ ...BASE, permissionMode: "read-only" })).rejects.toThrow(
      'Antigravity does not offer the permission mode "read-only"',
    );
  });

  it("#6989: reads its model, thinking level and mode by their ids, and sets the ones chosen", async () => {
    const it = await open();
    const { session, heard, acp } = it;
    expect(session.settings).toEqual({
      model: {
        route: { configId: "model" },
        current: "gemini-neon",
        values: ["gemini-neon", "gemini-helium"],
      },
      effort: {
        route: { configId: "thought_level" },
        current: "high",
        values: ["low", "medium", "high"],
      },
      mode: { route: { configId: "mode" }, current: "auto", values: MODES },
    });
    await session.startTurn({
      turnId: "t1",
      text: "hi",
      files: [],
      choice: { model: "gemini-helium", effort: "low", fast: false },
    });
    (await acp.next("session/prompt")).answer({ stopReason: "end_turn" });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(acp.sentOf("session/set_config_option").map((frame) => frame.params)).toEqual([
      { sessionId: SESSION, configId: "model", value: "gemini-helium" },
      { sessionId: SESSION, configId: "thought_level", value: "low" },
    ]);
  });

  it("#6989: a bot that asks first is held to the mode default before each prompt", async () => {
    const it = await open({ permissionMode: "ask" });
    const { session, acp } = it;
    expect(await answered(it, "t1")).toMatchObject({ outcome: "finished" });
    expect(session.settings.mode?.current).toBe("default");
    // Its mode changed by itself between turns: set again before the next prompt.
    acp.update({
      sessionUpdate: "config_option_update",
      configOptions: [select("mode", MODES, "auto")],
    });
    await flush();
    expect(await answered(it, "t2")).toMatchObject({ outcome: "finished" });
    expect(acp.sentOf("session/set_config_option").map((frame) => frame.params)).toEqual([
      { sessionId: SESSION, configId: "mode", value: "default" },
      { sessionId: SESSION, configId: "mode", value: "default" },
    ]);
    // Each one before its prompt.
    const order = acp.sent.map((frame) => frame.method).filter((method) => method !== undefined);
    expect(order.slice(order.indexOf("session/new") + 1)).toEqual([
      "session/set_config_option",
      "session/prompt",
      "session/set_config_option",
      "session/prompt",
    ]);
  });

  it("#6989: a bot with full access, or with no mode given, leaves the mode as Antigravity has it", async () => {
    for (const permissionMode of ["full-access", undefined] as const) {
      const it = await open(permissionMode === undefined ? {} : { permissionMode });
      expect(await answered(it, "t1")).toMatchObject({ outcome: "finished" });
      expect(it.acp.sentOf("session/set_config_option")).toEqual([]);
      expect(it.session.settings.mode?.current).toBe("auto");
    }
  });

  it("#6989: sends nothing for a bot that asks first when default isn't offered or isn't taken", async () => {
    const unlisted = await open(
      { permissionMode: "ask" },
      scriptedAntigravity(NAME, ["accept-edits", "auto", "plan"]),
    );
    await unlisted.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(await unlisted.heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "model_refused" },
    });
    expect(unlisted.acp.sentOf("session/prompt")).toEqual([]);

    // It answers the mode with another one in force.
    const kept = scriptedAntigravity().on("session/set_config_option", (call) =>
      call.answer({ configOptions: [select("mode", MODES, "auto")] }),
    );
    const refused = await open({ permissionMode: "ask" }, kept);
    await refused.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(await refused.heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "model_refused" },
    });
    expect(kept.sentOf("session/prompt")).toEqual([]);
  });

  it("#6989: offers only the one-time choices for a permission, and sends the one chosen", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "test it", files: [] });
    await acp.next("session/prompt");
    const asked = acp.ask("session/request_permission", PERMISSION, 7);
    await flush();
    expect(heard.of("request")).toMatchObject([
      {
        id: "acp:7",
        kind: "approval",
        prompt: "npm run test",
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
    expect((await asked).result).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
  });

  it.each(["/usage", "  /Usage now", "/model gemini-helium", "/auto"])(
    "#6989: sends nothing for %j, which would run one of its own commands",
    async (text) => {
      const { session, heard, acp } = await open();
      await session.startTurn({ turnId: "t1", text, files: [] });
      const command = text.trim().split(" ")[0]!.slice(1).toLowerCase();
      expect(await heard.ended("t1")).toEqual({
        type: "turn_ended",
        turnId: "t1",
        outcome: "failed",
        failure: {
          kind: "other",
          message: `Antigravity would run "/${command}" as one of its own commands, which a bot here doesn't run. Nothing was sent.`,
        },
      });
      expect(acp.sentOf("session/prompt")).toEqual([]);
    },
  );

  it("#6989: sends words that only mention a command, and a path", async () => {
    for (const text of ["/tmp/notes.txt is broken", "Don't run /usage"]) {
      const { session, acp } = await open();
      await session.startTurn({ turnId: "t1", text, files: [] });
      expect((await acp.next("session/prompt")).params.prompt).toEqual([{ type: "text", text }]);
    }
  });

  it("#6989: a prompt refused for want of a sign-in fails the turn as one", async () => {
    const { session, heard, acp } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).fail(-32000, "Authentication required");
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "auth_required", message: "Authentication required" },
    });
  });

  it("#6989: a program that answers its handshake as another, or as nothing, is sent nothing more", async () => {
    for (const name of ["Scripted", "Antigravity", null]) {
      const acp = scriptedAntigravity(name);
      const adapter = new AcpAdapter({
        agent: ANTIGRAVITY,
        version: "1",
        start: () => acp.process,
      });
      await expect(adapter.openSession(BASE)).rejects.toThrow(
        "The `agy` started for Antigravity didn't answer as Antigravity, so nothing more was sent to it",
      );
      expect(acp.sent.map((frame) => frame.method)).toEqual(["initialize"]);
    }
  });

  it("#6989: runs although its handshake names no version", async () => {
    const { acp } = await open();
    expect(acp.sentOf("session/new")).toHaveLength(1);
    expect(ANTIGRAVITY.majors).toBeUndefined();
  });
});

/**
 * The made-up program's environment, `more` saying what it is, with each start of it logged; and
 * the arguments of each start so far.
 */
function onFake(more: Record<string, string> = {}) {
  chmodSync(FAKE, 0o755);
  const log = join(tempDir("agy-log-"), "starts");
  const starts = () =>
    existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return { env: { PATH, FAKE_AGY_LOG: log, ...more }, starts };
}

const onProgram = (more: Partial<AcpAdapterOptions> = {}) =>
  new AcpAdapter({ agent: ANTIGRAVITY, version: "1", programPath: FAKE, ...more });

const lookOf = (env: Record<string, string>, more: Partial<LookInput> = {}): LookInput => ({
  env,
  cwd: tempDir("agy-look-"),
  signal: new AbortController().signal,
  ...more,
});

const sessionOf = (env: Record<string, string>, more: Partial<OpenSessionInput> = {}) => ({
  cwd: tempDir("agy-work-"),
  instructions: "",
  env,
  model: "gemini-neon",
  ...more,
});

describe("Antigravity's stand-in program, run for real", () => {
  it("#6989: a look reads its version, its sign-in by how `login --status` ends, then its models from a session, its own with the session's thinking levels", async () => {
    const { env, starts } = onFake();
    const runs: ProgramCall[] = [];
    const adapter = onProgram({ startProgram: (call) => (runs.push(call), spawnProgram(call)) });
    expect(await adapter.look(lookOf(env))).toEqual({
      found: true,
      signedIn: true,
      models: [
        {
          id: "gemini-neon",
          name: "gemini-neon",
          isDefault: true,
          efforts: ["low", "medium", "high"],
          defaultEffort: "high",
          fast: false,
        },
        { id: "gemini-helium", name: "gemini-helium", isDefault: false, efforts: [], fast: false },
      ],
    });
    // Its version first, and only once.
    expect(starts()).toEqual(["--version", "login --status", "acp"]);
    // Nothing the sign-in's run prints is kept.
    const status = runs.find((run) => run.args.join(" ") === "login --status")!;
    expect(status.onStdout).toBeTypeOf("function");
    expect(status.onStderr).toBeTypeOf("function");
  });

  it("#6989: a second look at the same program goes by the version it kept, and asks for it no more", async () => {
    const { env, starts } = onFake();
    const adapter = onProgram();
    const first = await adapter.look(lookOf(env));
    expect(await adapter.look(lookOf(env))).toEqual(first);
    expect(starts()).toEqual(["--version", "login --status", "acp", "login --status", "acp"]);
  });

  it("#6989: a look that keeps the list it has opens no session", async () => {
    const { env, starts } = onFake();
    const asked: unknown[] = [];
    const look = await onProgram().look(
      lookOf(env, { readModels: (seen) => (asked.push(seen), false) }),
    );
    expect(look).toEqual({ found: true, signedIn: true });
    expect(asked).toEqual([{ signedIn: true }]);
    expect(starts()).toEqual(["--version", "login --status"]);
  });

  it("#6989: a look signed out: `login --status` ends with 1, and nothing more runs", async () => {
    const { env, starts } = onFake({ FAKE_AGY_SIGNED_OUT: "1" });
    expect(await onProgram().look(lookOf(env))).toEqual({ found: true, signedIn: false });
    expect(starts()).toEqual(["--version", "login --status"]);
  });

  it("#6989: a `login --status` that ends any other way says nothing, and the session it opens does", async () => {
    const { env, starts } = onFake({ FAKE_AGY_SIGNED_OUT: "1" });
    const adapter = onProgram({
      startProgram: (call) =>
        call.args.includes("login")
          ? { ended: Promise.resolve({ code: 3, stdout: "" }), stop() {} }
          : spawnProgram(call),
    });
    expect(await adapter.look(lookOf(env))).toEqual({ found: true, signedIn: false });
    expect(starts()).toEqual(["--version", "acp"]);
  });

  it("#6989: an editor's launcher named agy is no Antigravity: a look finds none, and a session runs only its version", async () => {
    const { env, starts } = onFake({ FAKE_AGY_LAUNCHER: "1" });
    const adapter = onProgram();
    expect(await adapter.look(lookOf(env))).toEqual({ found: false });
    const opening = adapter.openSession(sessionOf(env));
    await expect(opening).rejects.toBeInstanceOf(ProgramNotFoundError);
    await expect(opening).rejects.toThrow(
      "The `agy` on the PATH didn't say it is Antigravity, so it was not started",
    );
    // Never with `acp`, nor with anything else.
    expect(starts()).toEqual(["--version", "--version"]);
  });

  it("#6989: a version before 1.6.4, or 1.6.4 with anything after a dash, runs nothing more", async () => {
    for (const version of ["1.5.30", "1.6.3", "1.6.4-1", "1.6.4-experimental"]) {
      const { env, starts } = onFake({ FAKE_AGY_VERSION: version });
      const adapter = onProgram();
      expect(await adapter.look(lookOf(env)), version).toEqual({
        found: true,
        needs: "runs",
        tooOld: version,
      });
      const opening = adapter.openSession(sessionOf(env));
      await expect(opening).rejects.toBeInstanceOf(ProgramNeedsError);
      await expect(opening).rejects.toThrow("Update Antigravity to use this bot.");
      expect(starts(), version).toEqual(["--version", "--version"]);
    }
  });

  it("#6989: 1.6.4, the first whose agy acp asks for its questions, runs", async () => {
    const { env } = onFake({ FAKE_AGY_VERSION: "1.6.4" });
    const look = await onProgram().look(lookOf(env, { readModels: () => false }));
    expect(look).toEqual({ found: true, signedIn: true });
  });

  it("#6989: a version that can't be heard: a look says so, and a session starts nothing", async () => {
    const { env } = onFake();
    let sessions = 0;
    const adapter = onProgram({
      startProgram: () => {
        throw new Error("no answer");
      },
      start: () => {
        sessions += 1;
        throw new Error("nothing is started");
      },
    });
    expect(await adapter.look(lookOf(env))).toEqual({ found: true, needs: "version" });
    const opening = adapter.openSession(sessionOf(env));
    await expect(opening).rejects.toBeInstanceOf(ProgramNeedsError);
    await expect(opening).rejects.toThrow("Couldn't check Antigravity's version. Try again.");
    expect(sessions).toBe(0);
  });

  it("#6989: a turn on the model chosen, and a permission answered with Allow", async () => {
    const { env, starts } = onFake();
    const session = await onProgram().openSession(sessionOf(env, { model: "gemini-helium" }));
    const heard = new Heard(session);
    try {
      await session.startTurn({
        turnId: "t1",
        text: "hello",
        files: [],
        choice: { model: "gemini-helium", fast: false },
      });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      expect(heard.of("message").at(-1)).toMatchObject({ text: "On gemini-helium, in auto." });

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
    expect(starts()).toEqual(["--version", "acp"]);
  });

  it("#6989: a bot that asks first runs in the mode default", async () => {
    const { env } = onFake();
    const session = await onProgram().openSession(sessionOf(env, { permissionMode: "ask" }));
    const heard = new Heard(session);
    try {
      await session.startTurn({ turnId: "t1", text: "hello", files: [] });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      expect(heard.of("message").at(-1)).toMatchObject({ text: "On gemini-neon, in default." });
    } finally {
      await session.close();
    }
  });

  it("#6989: a session refused for want of a sign-in fails as one, by the protocol's own code", async () => {
    const { env } = onFake({ FAKE_AGY_SIGNED_OUT: "1" });
    const opening = onProgram().openSession(sessionOf(env));
    await expect(opening).rejects.toBeInstanceOf(SignInNeededError);
    await expect(opening).rejects.toThrow("Authentication required");
  });

  it("#6989: a program that says its version but answers as another is sent nothing more", async () => {
    const { env } = onFake({ FAKE_AGY_NAME: "Other ACP Server" });
    await expect(onProgram().openSession(sessionOf(env))).rejects.toThrow(
      "The `agy` started for Antigravity didn't answer as Antigravity, so nothing more was sent to it",
    );
  });
});

describe("Antigravity installed on Windows while the engine runs", () => {
  const LOCAL = "D:\\Local Data";
  const INSTALLED = `${LOCAL}\\agy\\bin\\agy.exe`;
  /** The engine's own variables, from before the install: its PATH has no Antigravity. */
  const BEFORE = { Path: "D:\\Tools", LocalAppData: LOCAL };

  /** A made-up Windows computer with only these files, whose names match in any case. */
  const windows = (...files: string[]) => ({
    platform: "win32" as const,
    exists: (path: string) => files.some((file) => file.toLowerCase() === path.toLowerCase()),
  });
  const find = (env: Record<string, string>, ...files: string[]) =>
    findAcpProgram(ANTIGRAVITY, env, undefined, windows(...files));

  it("#6989: with none on the PATH, the one in its installer's folder is found, whatever the letter case, drive or share", async () => {
    expect(await find(BEFORE)).toBeUndefined();
    expect(await find(BEFORE, INSTALLED)).toBe(INSTALLED);
    for (const name of ["LOCALAPPDATA", "localappdata"])
      expect(await find({ [name]: LOCAL }, INSTALLED), name).toBe(INSTALLED);
    const share = "\\\\server\\people\\Sam";
    expect(await find({ LOCALAPPDATA: share }, `${share}\\agy\\bin\\agy.exe`)).toBe(
      `${share}\\agy\\bin\\agy.exe`,
    );
  });

  it("#6989: with no local app data named, the profile's own is looked in", async () => {
    const program = "E:\\Sam\\AppData\\Local\\agy\\bin\\agy.exe";
    for (const local of [{}, { LOCALAPPDATA: "" }, { LOCALAPPDATA: " " }])
      expect(await find({ UserProfile: "E:\\Sam", ...local }, program)).toBe(program);
    expect(await find({}, program)).toBeUndefined();
  });

  it("#6989: local app data that names no drive or share is never looked in", async () => {
    // Any file at the installer's place, wherever that is.
    const anywhere = {
      platform: "win32" as const,
      exists: (path: string) => path.toLowerCase().endsWith("\\agy\\bin\\agy.exe"),
    };
    for (const local of ["Local", ".", "..\\Local", "\\Local", "D:Local", "/Local"])
      expect(
        await findAcpProgram(
          ANTIGRAVITY,
          { USERPROFILE: "E:\\Sam", LOCALAPPDATA: local },
          undefined,
          anywhere,
        ),
        local,
      ).toBeUndefined();
    expect(
      await findAcpProgram(ANTIGRAVITY, { USERPROFILE: "Sam" }, undefined, anywhere),
    ).toBeUndefined();
  });

  it("#6989: only the .exe at that exact place is taken, and a program on the PATH comes first", async () => {
    const others = [
      `${LOCAL}\\agy\\bin\\agy.cmd`,
      `${LOCAL}\\agy\\agy.exe`,
      `${LOCAL}\\Programs\\Antigravity\\bin\\agy.exe`,
      "C:\\Program Files\\agy\\bin\\agy.exe",
    ];
    expect(await find(BEFORE, ...others)).toBeUndefined();
    const first = "D:\\Tools\\agy.cmd";
    expect((await find(BEFORE, first, INSTALLED))?.toLowerCase()).toBe(first.toLowerCase());
  });

  it("#6989: no other agent is looked for there, and no other system looks there", async () => {
    const folder = `${LOCAL}\\agy\\bin`;
    const host = windows(
      INSTALLED,
      `${folder}\\opencode.exe`,
      `${folder}\\copilot.exe`,
      `${folder}\\kiro-cli.exe`,
    );
    for (const agent of [OPENCODE, COPILOT, KIRO])
      expect(await findAcpProgram(agent, BEFORE, undefined, host), agent.name).toBeUndefined();
    for (const platform of ["darwin", "linux"] as const)
      expect(
        await findAcpProgram(ANTIGRAVITY, { PATH: "", LOCALAPPDATA: LOCAL }, undefined, {
          ...host,
          platform,
        }),
      ).toBeUndefined();
  });
});
