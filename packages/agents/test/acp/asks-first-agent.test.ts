// The agent of OpenCode's a bot that asks first runs as: the binding's own, in every message, by
// the bot's rules. Scripted, and over a made-up program: no OpenCode and no model runs here.

import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { PermissionMode, RequestEvent, TurnEndedEvent } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { LOCAL_HOST, type LocalAccess } from "../../src/acp/local-access.ts";
import { askLocal } from "../../src/acp/local-status.ts";
import {
  OPENCODE,
  OPENCODE_ASKING_AGENT,
  OPENCODE_BINDING_VARIABLE,
  openCodeBinding,
  openCodeRulesInForce,
} from "../../src/acp/opencode.ts";
import { ACP_DEADLINES_MS } from "../../src/acp/rpc.ts";
import { LOADING_MS, LOADING_SAID_MS, RULES_TRIES } from "../../src/acp/session.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import { GONE, KEPT, otherFolder } from "../other-folder.ts";
import { configSent } from "./opencode-answers.ts";
import { flush, CONFIG, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

type Rules = Record<string, string | Record<string, string>>;
interface Settings {
  plugin?: string[];
  permission?: Rules | string;
  default_agent?: string;
  agent?: Record<string, { permission?: Rules; mode?: string; disable?: boolean }>;
}
interface Rule {
  permission: string;
  pattern: string;
  action: string;
}

/** One word stands for everything. */
const written = (rules: Rules | string): Rules =>
  typeof rules === "string" ? { "*": rules } : rules;
const rulesOf = (rules: Rules | string = {}): Rule[] =>
  Object.entries(written(rules)).flatMap(([permission, rule]) =>
    Object.entries(typeof rule === "string" ? { "*": rule } : rule).map(([pattern, action]) => ({
      permission,
      pattern,
      action,
    })),
  );
/**
 * What OpenCode makes of a person's settings, the binding and what it reads after that: its agents,
 * the default one first, and its settings.
 */
const readOf = (theirs: Settings, env: Readonly<Record<string, string>>, after: Settings = {}) => [
  theirs,
  JSON.parse(env[OPENCODE_BINDING_VARIABLE]!) as Settings,
  after,
];
const configOf = (...given: Parameters<typeof readOf>) => {
  const read = readOf(...given);
  const names = new Set(read.flatMap((each) => Object.keys(each.agent ?? {})));
  return configSent({
    permission: Object.assign({}, ...read.map((each) => written(each.permission ?? {}))) as Rules,
    default_agent: read.findLast((each) => each.default_agent)?.default_agent,
    plugin: read.flatMap((each) => each.plugin ?? []),
    agent: Object.fromEntries(
      [...names].map((name) => [
        name,
        Object.assign({}, ...read.map((each) => each.agent?.[name])),
      ]),
    ),
  });
};
function agentsOf(...given: Parameters<typeof readOf>) {
  const read = readOf(...given);
  const everyone = Object.assign({}, ...read.map((each) => written(each.permission ?? {})));
  const names = new Set([
    "build",
    "plan",
    ...read.flatMap((each) => Object.keys(each.agent ?? {})),
  ]);
  const first = read.findLast((each) => each.default_agent)?.default_agent ?? "build";
  const on = [...names].filter((name) => !read.some((each) => each.agent?.[name]?.disable));
  const agents = on.map((name) => ({
    name,
    mode: read.findLast((each) => each.agent?.[name]?.mode)?.agent?.[name]?.mode ?? "all",
    permission: [
      { permission: "*", pattern: "*", action: "allow" },
      ...rulesOf(everyone),
      ...read.flatMap((each) => rulesOf(each.agent?.[name]?.permission)),
      { permission: "external_directory", pattern: "/cut/*", action: "allow" },
    ],
  }));
  return agents.toSorted(
    (a, b) => Number(b.name === first) - Number(a.name === first) || a.name.localeCompare(b.name),
  );
}
const matches = (pattern: string, value: string) =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
      .replaceAll("*", ".*")
      .replaceAll("?", ".")}$`,
    "su",
  ).test(value);
/** What the last rule that matches says of `call` on `target`. */
const decided = (rules: readonly Rule[], call: string, target: string) =>
  rules.findLast((rule) => matches(rule.permission, call) && matches(rule.pattern, target))?.action;

const ENV = (mode: PermissionMode) => openCodeBinding("local/small", mode)!;
const PEOPLE: [string, Settings][] = [
  ["nothing of their own", {}],
  [
    "a default agent",
    { default_agent: "mine", agent: { mine: { permission: { bash: "allow", edit: "allow" } } } },
  ],
  ["one word for everything", { permission: "allow" }],
  ["rules for one command", { permission: { bash: { "*": "ask", "git *": "allow" } } }],
];
/** The tools OpenCode has of its own, as it lists them. */
const TOOLS = ["invalid", "bash", "read", "glob", "grep", "edit", "write", "task"].concat([
  "webfetch",
  "todowrite",
  "websearch",
  "skill",
  "apply_patch",
]);
/** By its rules, with nothing of the person's left out. */
const TAKEN = { without: ["helpers"] };
/** A conversation as OpenCode gives it, with rules of its own or none. */
const CHAT = { id: SESSION, title: "hi", directory: "/work" };
const inForce = (agents: unknown, env: Readonly<Record<string, string>>, chat: unknown = CHAT) =>
  openCodeRulesInForce([agents, chat, configOf({}, env), TOOLS], { cwd: "/work", env });

describe("the agent of a bot that asks first on OpenCode", () => {
  it.each(PEOPLE)("#5080: is Clawtrate's own, by its rules, with %s", (_, theirs) => {
    const env = ENV("ask");
    const agents = agentsOf(theirs, env);
    const first = agents.find(({ name }) => name === OPENCODE_ASKING_AGENT);
    expect(first).toMatchObject({ mode: "primary" });
    for (const [call, target] of [
      ["bash", "git push"],
      ["edit", "notes.txt"],
      ["write", "notes.txt"],
      ["webfetch", "https://example.com"],
      ["notes_send", "*"],
    ] as const)
      expect(decided(first!.permission, call, target), call).toBe("ask");
    for (const call of ["read", "glob", "grep", "list"])
      expect(decided(first!.permission, call, "notes.txt"), call).toBe("allow");
    // It starts no helper, which would run as an agent of its own, and doesn't become another.
    for (const call of ["task", "plan_enter", "plan_exit"])
      expect(decided(first!.permission, call, "mine"), call).toBe("deny");
    const answers = [agents, CHAT, configOf(theirs, env), TOOLS];
    expect(openCodeRulesInForce(answers, { cwd: "/work", env })).toMatchObject({
      without: ["helpers", ...(theirs.default_agent ? ["agent"] : [])],
    });
  });

  it("#5080: what OpenCode runs for itself beside a chat has no tools", () => {
    const env = ENV("ask");
    const agents = agentsOf({ permission: "allow" }, env);
    for (const name of ["title", "summary", "compaction"]) {
      const { permission } = agents.find((agent) => agent.name === name)!;
      for (const call of ["bash", "edit", "read", "webfetch", "notes_send", "task"])
        expect(decided(permission, call, "x"), `${name} ${call}`).toBe("deny");
    }
  });

  it("#5080: a rule of the person's is text to OpenCode, never something to fill in", () => {
    const theirs = [{ permission: "read", pattern: "{file:/a}", action: "deny" }];
    const text = openCodeBinding("local/small", "ask", [], theirs)![OPENCODE_BINDING_VARIABLE]!;
    expect(text).not.toContain("{file:");
    expect(
      rulesOf((JSON.parse(text) as Settings).agent![OPENCODE_ASKING_AGENT]!.permission),
    ).toContainEqual(theirs[0]);
  });

  it("#5080: doesn't count as by its rules with anything after them", () => {
    const env = ENV("ask");
    const after = { agent: { [OPENCODE_ASKING_AGENT]: { permission: { bash: "allow" } } } };
    expect(inForce(agentsOf({}, env, after), env)).toBe(false);
  });

  it("#5080: doesn't count as by its rules in a conversation that has some of its own", () => {
    const env = ENV("ask");
    const agents = agentsOf({}, env);
    const rule = { permission: "bash", pattern: "*", action: "allow" };
    for (const permission of [[rule], { bash: "allow" }, "allow"])
      expect(inForce(agents, env, { ...CHAT, permission })).toBe(false);
    for (const permission of [undefined, null, []])
      expect(inForce(agents, env, { ...CHAT, permission })).toEqual(TAKEN);
    for (const chat of [null, [], "no", {}]) expect(inForce(agents, env, chat)).toBeUndefined();
  });

  it("#5080: doesn't count as by its rules in a conversation of another folder, whatever its name", () => {
    const env = ENV("ask");
    const agents = agentsOf({}, env);
    const folder = tempDir("asks-first-");
    mkdirSync(join(folder, "work"));
    symlinkSync(join(folder, "work"), join(folder, "same"));
    const isFor = (cwd: string, directory?: string) =>
      openCodeRulesInForce([agents, { ...CHAT, directory }, configOf({}, env), TOOLS], {
        cwd,
        env,
      });
    expect(isFor("/work", "/other")).toBe(false);
    expect(isFor("/work")).toBe(false);
    expect(isFor(join(folder, "same"), realpathSync(join(folder, "work")))).toEqual(TAKEN);
    expect(isFor(join(folder, "work"), folder)).toBe(false);
  });

  it("#5080: is not made for a bot with full access, whose agent stays the person's choice", () => {
    for (const mode of ["full-access", undefined] as const) {
      const binding = JSON.parse(
        openCodeBinding("local/small", mode)![OPENCODE_BINDING_VARIABLE]!,
      ) as Settings;
      expect(binding).not.toHaveProperty("default_agent");
      expect(binding.agent).not.toHaveProperty(OPENCODE_ASKING_AGENT);
    }
  });

  it("#5080: counts as by its rules only with all of them last, in their order", () => {
    const env = ENV("ask");
    const agents = agentsOf({}, env);
    const own = agents.find(({ name }) => name === OPENCODE_ASKING_AGENT)!;
    const others = agents.filter((agent) => agent !== own);
    const withRules = (permission: Rule[]) => [...others, { ...own, permission }];
    const allow = { permission: "bash", pattern: "*", action: "allow" };
    const [, ...rest] = own.permission.toReversed();
    expect(inForce(withRules([...own.permission, allow]), env)).toBe(false);
    expect(inForce(withRules([allow, ...own.permission]), env)).toEqual(TAKEN);
    expect(inForce(withRules(rest), env)).toBe(false);
    expect(inForce(withRules(own.permission.slice(-4)), env)).toBe(false);
    expect(inForce(withRules([]), env)).toBe(false);
    // One it can't read counts as one of another's.
    expect(inForce(withRules([...own.permission, "bash" as never]), env)).toBe(false);
    expect(inForce(others, env)).toBe(false);
    for (const answer of [undefined, null, {}, "no"]) expect(inForce(answer, env)).toBeUndefined();
  });
});

const NOT_TAKEN = {
  kind: "other",
  rulesNotTaken: true,
  message: "OpenCode didn't take the rules for Ask before changes, so nothing was sent. Try again.",
};
const SET = "session/set_config_option";

/** OpenCode's settings with these agents to choose from, on `current`. */
const modes = (current: string, names = ["build", "mine", OPENCODE_ASKING_AGENT]) => [
  CONFIG[0]!,
  { ...CONFIG[1]!, currentValue: current, options: names.map((name) => ({ value: name, name })) },
];

/** A session on a scripted OpenCode whose agents are what `theirs` makes of them, asked each time. */
async function open({
  current = OPENCODE_ASKING_AGENT,
  names,
  permissionMode = "ask",
  resume = false,
  chat = CHAT,
  loads,
  missing,
  clock = new ManualClock(),
  theirs = () => ({}),
  config = (answer) => answer,
  tools = () => TOOLS,
  says,
  port = () => undefined,
}: {
  current?: string;
  names?: string[];
  permissionMode?: PermissionMode;
  resume?: boolean;
  /** What it answers of the conversation; `began`: once a new one was begun. */
  chat?: unknown | ((began: boolean) => unknown);
  /** What it does as it is to take the conversation up; it does so without. */
  loads?: Parameters<ScriptedAcp["on"]>[1];
  /** What it answers of the conversation with status 404. */
  missing?: unknown;
  clock?: ManualClock;
  /** The person's own settings, as its `nth` start reads them, once. */
  theirs?: (nth: number) => Settings;
  /** What it answers of its settings. */
  config?: (answer: unknown) => unknown;
  /** What it answers of its tools, on its `nth` start. */
  tools?: (nth: number) => unknown;
  /** What it answers of its agents the `nth` time. */
  says?: (nth: number, agents: unknown) => unknown;
  /** What it answers of its open questions and its folder, and to an answer of `body`. */
  port?: (path: string, body?: object) => unknown;
} = {}) {
  /** One for each start. */
  const started = (): ScriptedAcp => {
    let settings: Record<string, unknown>[] = modes(current, names);
    const setup = () => ({ sessionId: SESSION, configOptions: settings });
    return new ScriptedAcp()
      .on("session/new", (call) => call.answer(setup()))
      .on("session/load", loads ?? ((call) => call.answer(setup())))
      .on(SET, (call) => {
        const { configId, value } = call.params;
        settings = settings.map((option) =>
          option.id === configId ? { ...option, currentValue: value } : option,
        );
        call.answer(setup());
      });
  };
  const acps: ScriptedAcp[] = [];
  const asked: string[] = [];
  let env: Readonly<Record<string, string>> = {};
  let read: Settings = {};
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1",
    clock,
    start: (launch) => {
      env = launch.env;
      const acp = started();
      acps.push(acp);
      read = theirs(acps.length);
      return acp.process;
    },
    askLocal: async (_: LocalAccess, path: string, body?: object, __?: boolean, status = 200) => {
      if (status !== 200) return path === `/session/${SESSION}?directory=%2Fwork` && missing;
      if (/^\/(permission|path)\b/u.test(path)) return port(path, body);
      if (path === `/session/${SESSION}?directory=%2Fwork`)
        return typeof chat === "function"
          ? chat(acps.at(-1)!.sentOf("session/new").length > 0)
          : chat;
      if (path === "/config?directory=%2Fwork") return config(configOf(read, env));
      if (path === "/experimental/tool/ids?directory=%2Fwork") return tools(acps.length);
      asked.push(path);
      const agents = agentsOf(read, env);
      return says ? says(asked.length, agents) : agents;
    },
  });
  const session = await adapter.openSession({
    cwd: "/work",
    instructions: "",
    env: {},
    model: "local/small",
    permissionMode,
    ...(resume ? { resumeSessionId: SESSION } : {}),
  });
  const heard = new Heard(session);
  const failureOf = async (turnId: string) => {
    await session.startTurn({ turnId, text: "hi", files: [] });
    return ((await heard.ended(turnId)) as TurnEndedEvent & { failure: unknown }).failure;
  };
  const bindings = () => JSON.parse(env[OPENCODE_BINDING_VARIABLE]!) as Settings;
  return { acp: acps[0]!, acps, bindings, session, heard, asked, clock, failureOf };
}

describe("a person's no in their own OpenCode, for a bot that asks first", () => {
  const no = (...files: string[]): Settings => ({
    permission: { read: Object.fromEntries(files.map((file) => [file, "deny"])) },
  });
  const send = async (
    { session, heard, acps }: Awaited<ReturnType<typeof open>>,
    turnId: string,
  ) => {
    await session.startTurn({ turnId, text: "hi", files: [] });
    (await acps.at(-1)!.next("session/prompt")).answer({ stopReason: "end_turn" });
    await heard.ended(turnId);
  };

  it("#5080: starts OpenCode once more with it before the first message, and not again", async () => {
    const it = await open({ current: "mine", theirs: () => no("secret") });
    await send(it, "t1");
    await send(it, "t2");
    expect(it.acps).toHaveLength(2);
    expect(it.acps[0]!.sentOf("session/prompt")).toEqual([]);
    expect(it.acps[1]!.sentOf("session/prompt")).toHaveLength(2);
    expect(it.acps[1]!.sentOf("session/load")).toHaveLength(1);
    expect(it.acps[1]!.sentOf(SET)).toMatchObject([
      { params: { configId: "mode", value: OPENCODE_ASKING_AGENT } },
    ]);
    const { permission } = it.bindings().agent![OPENCODE_ASKING_AGENT]!;
    expect(decided(rulesOf(permission), "read", "secret")).toBe("deny");
  });

  it.each<[string[], Settings]>([
    [["build"], {}],
    [["mine"], { default_agent: "mine" }],
    [["mine", "plan"], { agent: { build: { disable: true } } }],
    [["plan"], { agent: { build: { disable: true }, mine: { mode: "subagent" } } }],
  ])("#5080: is that of the agents their own chats run on: %j", async (chats, theirs) => {
    const { agent, ...set } = theirs;
    const files = ["build", "mine", "plan"];
    const all = files.map((name) => [name, { ...no(name), ...agent?.[name] }]);
    const it = await open({ theirs: () => ({ ...set, agent: Object.fromEntries(all) }) });
    await send(it, "t1");
    const rules = rulesOf(it.bindings().agent![OPENCODE_ASKING_AGENT]!.permission);
    expect(files.filter((file) => decided(rules, "read", file) === "deny")).toEqual(chats);
  });

  it("#5080: holds in the order they wrote it", async () => {
    const permission = { "*": "allow", bash: "deny" };
    for (const theirs of [{ permission }, { agent: { build: { permission } } }]) {
      const it = await open({ theirs: () => theirs });
      await send(it, "t1");
      const rules = rulesOf(it.bindings().agent![OPENCODE_ASKING_AGENT]!.permission);
      expect(decided(rules, "bash", "ls")).toBe("deny");
      expect(decided(rules, "edit", "a.txt")).toBe("ask");
    }
  });

  it("#5080: nothing is sent when its order can't be told, and without one it needn't be", async () => {
    const others = (_: number, agents: unknown) =>
      (agents as { name: string; permission: Rule[] }[]).map((each) =>
        each.name === "build"
          ? { ...each, permission: [{ permission: "x", pattern: "*", action: "ask" }] }
          : each,
      );
    const it = await open({ theirs: () => no("secret"), says: others });
    expect(await it.failureOf("t1")).toEqual(NOT_TAKEN);
    for (const acp of it.acps) expect(acp.sentOf("session/prompt")).toEqual([]);
    await send(await open({ theirs: () => ({ permission: { bash: "ask" } }), says: others }), "t1");
  });

  it("#5080: one added later counts from OpenCode's next start", async () => {
    let now = no();
    const first = await open({ theirs: () => now });
    await send(first, "t1");
    now = no("secret");
    await send(first, "t2");
    expect(first.acps).toHaveLength(1);
    const next = await open({ theirs: () => now, resume: true });
    await send(next, "t3");
    expect(next.acps).toHaveLength(2);
    expect(next.acps[0]!.sentOf("session/prompt")).toEqual([]);
  });

  it("#5080: one that is another after each start isn't chased: nothing is sent, and what it is stays unsaid", async () => {
    const it = await open({ theirs: (nth) => no(`secret-${nth}`) });
    expect(await it.failureOf("t1")).toEqual(NOT_TAKEN);
    expect(it.acps).toHaveLength(2);
    for (const acp of it.acps) expect(acp.sentOf("session/prompt")).toEqual([]);
    expect(JSON.stringify(it.heard.events)).not.toContain("secret");
  });

  it("#5080: a chat Stop was pressed in meanwhile isn't sent, and OpenCode isn't started again", async () => {
    let stopping: Promise<unknown> | undefined;
    const it = await open({
      theirs: () => no("secret"),
      config: (answer) => ((stopping ??= it.session.interruptTurn()), answer),
    });
    await it.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await stopping;
    expect(await it.heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    expect(it.acps).toHaveLength(1);
  });

  it("#5080: a bot with full access isn't started again for it", async () => {
    const it = await open({ theirs: () => no("secret"), permissionMode: "full-access" });
    await send(it, "t1");
    expect(it.acps).toHaveLength(1);
  });
});

describe("a conversation taken up again on OpenCode", () => {
  it.each<PermissionMode>(["ask", "full-access"])(
    "#5080: goes on in a new one when it is of another folder than the bot's: %s",
    async (permissionMode) => {
      const chat = (began: boolean) => ({ ...CHAT, directory: began ? "/work" : "/other" });
      const { acp, session, heard } = await open({ chat, resume: true, permissionMode });
      expect(heard.events).toContainEqual(
        expect.objectContaining({ type: "session", status: "ready", conversationGone: true }),
      );
      await session.startTurn({ turnId: "t1", text: "hi", files: [] });
      await acp.next("session/prompt");
      expect(acp.sentOf("session/load")).toHaveLength(1);
      expect(acp.sentOf("session/new")).toHaveLength(1);
    },
  );

  it("#5080: stays when it is of the bot's folder, or OpenCode doesn't say", async () => {
    const { directory: _, ...unsaid } = CHAT;
    for (const chat of [CHAT, unsaid, null]) {
      const { acp, heard } = await open({ chat, resume: true });
      expect(acp.sentOf("session/new")).toEqual([]);
      expect(JSON.stringify(heard.events)).not.toContain("conversationGone");
    }
  });

  /** As OpenCode says that it has no such conversation. */
  const NONE = { name: "NotFoundError", data: { message: `Session not found: ${SESSION}` } };
  const failed: NonNullable<Parameters<typeof open>[0]>["loads"] = (call) =>
    call.fail(-32603, "Internal error");

  it.each<PermissionMode>(["ask", "full-access"])(
    "#5829: goes on in a new one when OpenCode doesn't have it: %s",
    async (permissionMode) => {
      const { acp, session, heard } = await open({
        ...{ resume: true, permissionMode, loads: failed, missing: NONE, current: "build" },
      });
      expect(heard.events).toContainEqual(
        expect.objectContaining({ type: "session", status: "ready", conversationGone: true }),
      );
      await session.startTurn({ turnId: "t1", text: "hi", files: [] });
      await acp.next("session/prompt");
      expect(acp.sentOf("session/load")).toHaveLength(1);
      expect(acp.sentOf("session/new")).toHaveLength(1);
      // The new one has the rules of a bot that asks first, as any other of its chats.
      expect(acp.sentOf(SET)).toMatchObject(
        permissionMode === "ask"
          ? [{ params: { configId: "mode", value: OPENCODE_ASKING_AGENT } }]
          : [],
      );
    },
  );

  it.each<[string, unknown]>([
    ["gives no answer that it has none", undefined],
    ["says something else isn't there", { name: "UnknownError", data: {} }],
    ["answers with no words of its own", "Not found"],
  ])("#5829: can't be taken up, and no new one begins, when OpenCode %s", async (_, missing) => {
    await expect(open({ resume: true, loads: failed, missing })).rejects.toThrow("Internal error");
  });

  it("#5829: a run is over, and the session with it, when OpenCode doesn't have it any more", async () => {
    const it = await open({ missing: NONE, permissionMode: "full-access" });
    const run = async (
      turnId: string,
      answer: (call: Awaited<ReturnType<typeof next>>) => void,
    ) => {
      await it.session.startTurn({ turnId, text: "hi", files: [] });
      answer(await next());
      return it.heard.ended(turnId);
    };
    const next = () => it.acp.next("session/prompt");
    // A sign-in it needs is that, whatever else.
    expect(await run("t1", (call) => call.fail(-32000, "Sign in"))).toMatchObject({
      failure: { kind: "auth_required" },
    });
    expect(await run("t2", (call) => call.fail(-32603, "Internal error"))).toMatchObject({
      failure: { kind: "other", message: "Internal error", conversationGone: true },
    });
    expect(it.heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    expect(it.acp.sentOf("session/new")).toHaveLength(1);
  });

  it("#5829: a run fails as ever, and the session stays, when OpenCode doesn't say so", async () => {
    const { session, heard, acp } = await open({ permissionMode: "full-access" });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).fail(-32603, "Internal error");
    const { failure } = (await heard.ended("t1")) as { failure: unknown };
    expect(failure).toEqual({ kind: "other", message: "Internal error" });
    await session.startTurn({ turnId: "t2", text: "hi", files: [] });
    (await acp.next("session/prompt")).answer({ stopReason: "end_turn" });
    expect(await heard.ended("t2")).toMatchObject({ outcome: "finished" });
  });

  it("#5829: that takes too long to be taken up isn't taken for one OpenCode doesn't have", async () => {
    const clock = new ManualClock();
    const loads = vi.fn();
    const opening = expect(open({ resume: true, clock, loads, missing: NONE })).rejects.toThrow(
      "session/load",
    );
    await vi.waitFor(() => expect(loads).toHaveBeenCalled());
    clock.pass(ACP_DEADLINES_MS["session/load"]!);
    await opening;
  });

  it("#5829: is one OpenCode doesn't have only by its own whole answer with status 404", async () => {
    const answers: Record<string, [number, string]> = {
      "/gone": [404, JSON.stringify(NONE)],
      "/there": [200, JSON.stringify(CHAT)],
      "/failed": [500, JSON.stringify(NONE)],
      "/locked": [401, ""],
      "/empty": [404, ""],
      "/page": [404, "<h1>Not found</h1>"],
    };
    const server = createServer(({ url }, answer) => {
      const [status, body] = answers[url!]!;
      answer.writeHead(status).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, LOCAL_HOST, resolve));
    const { port } = server.address() as AddressInfo;
    const said = (path: string) => askLocal({ port }, path, undefined, false, 404);
    for (const path of Object.keys(answers))
      expect(OPENCODE.gone!.read(await said(path)), path).toBe(path === "/gone");
    // Whoever asks for anything else is given no such answer.
    expect(await askLocal({ port }, "/gone")).toBeUndefined();
    await new Promise((resolve) => server.close(resolve));
    expect(OPENCODE.gone!.read(await said("/gone"))).toBe(false);
  });
});

describe("the tools of a bot that asks first on OpenCode", () => {
  const sent = async (tools: unknown, theirs: Settings = {}) => {
    const it = await open({ tools: () => tools, theirs: () => theirs });
    await it.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await it.acps.at(-1)!.next("session/prompt")).answer({ stopReason: "end_turn" });
    await it.heard.ended("t1");
    const { events } = it.heard;
    const said = events.flatMap((each) => (each.type === "notice" ? [each.notice] : []));
    const rules = rulesOf(it.bindings().agent![OPENCODE_ASKING_AGENT]!.permission);
    return { ...it, rules, said };
  };

  it("#5080: are OpenCode's own; one a person added is left out", async () => {
    const { acps, rules, said } = await sent([...TOOLS, "weather", "notes_send"]);
    expect(acps).toHaveLength(2);
    expect(acps[0]!.sentOf("session/prompt")).toEqual([]);
    for (const name of ["weather", "notes_send"]) expect(decided(rules, name, "*")).toBe("deny");
    expect(decided(rules, "bash", "ls")).toBe("ask");
    expect(decided(rules, "read", "a.txt")).toBe("allow");
    expect(said).toEqual([{ kind: "asks_without", parts: ["helpers", "tools"] }]);
  });

  it.each(["lsp", "question"])(
    "#5080: %s, which OpenCode has only sometimes, is left out too, and isn't said to be the person's",
    async (name) => {
      const { rules, said } = await sent([...TOOLS, name]);
      expect(decided(rules, name, "*")).toBe("deny");
      expect(said).toEqual([{ kind: "asks_without", parts: ["helpers"] }]);
    },
  );

  it("#5080: what is left out is said by its kind, and only what is there", async () => {
    const theirs = { default_agent: "mine", agent: { mine: {} }, plugin: ["one"] };
    const { said } = await sent([...TOOLS, "weather"], theirs);
    expect(said).toEqual([
      { kind: "asks_without", parts: ["helpers", "agent", "tools", "plugins"] },
    ]);
  });

  it.each<[string, unknown]>([
    ["can't be left out alone", [...TOOLS, "read_mcp_resource"]],
    ["isn't known, as OpenCode doesn't say", undefined],
    ["isn't known, as the answer isn't a list of names", [...TOOLS, 1]],
  ])("#5080: nothing is sent when one %s", async (_, tools) => {
    const { acps, failureOf } = await open({ tools: () => tools });
    expect(await failureOf("t1")).toEqual(NOT_TAKEN);
    for (const acp of acps) expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("#5080: nothing is sent when one stands under a name of OpenCode's own, and it says which", async () => {
    const tools = [...TOOLS, "weather", "weather", "grep", "bash"];
    const { acps, failureOf } = await open({ tools: () => tools });
    expect(await failureOf("t1")).toEqual({ ...NOT_TAKEN, toolTwice: "grep" });
    for (const acp of acps) expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  /** An OpenCode still loading: each time its tools are asked for, `answers` has one to give. */
  const loading = async () => {
    const answers: ((tools: unknown) => void)[] = [];
    const it = await open({ tools: () => new Promise((resolve) => answers.push(resolve)) });
    const start = (turnId: string) => void it.session.startTurn({ turnId, text: "hi", files: [] });
    const asksFor = (times: number) => vi.waitFor(() => expect(answers).toHaveLength(times));
    return { ...it, answers, start, asksFor };
  };

  it("#5810: a message waits until they are loaded, and then goes out", async () => {
    const { acp, answers, start, asksFor } = await loading();
    start("t1");
    await asksFor(1);
    await flush();
    expect(acp.sentOf("session/prompt")).toEqual([]);
    answers[0]!(TOOLS);
    await acp.next("session/prompt");
    expect(answers).toHaveLength(1);
  });

  it("#5810: after 90 seconds nothing is sent, and the next message waits for the same answer of the same OpenCode", async () => {
    expect(LOADING_MS).toBe(90_000);
    const { acp, acps, answers, clock, heard, start, asksFor } = await loading();
    const ended = heard.ended("t1");
    start("t1");
    await asksFor(1);
    await flush();
    clock.pass(LOADING_MS);
    expect(await ended).toMatchObject({
      outcome: "failed",
      failure: { ...NOT_TAKEN, stillLoading: true },
    });
    expect(heard.events.at(-1)).toMatchObject({ type: "turn_ended" });
    start("t2");
    await flush();
    expect(acp.sentOf("session/prompt")).toEqual([]);
    answers[0]!(TOOLS);
    await acp.next("session/prompt");
    expect([acps.length, answers.length]).toEqual([1, 1]);
  });

  it("#5810: the chat is told of that wait after 5 seconds, until it is over", async () => {
    expect(LOADING_SAID_MS).toBe(5_000);
    const { acp, answers, clock, heard, start, asksFor } = await loading();
    const said = () => heard.events.filter(({ type }) => type === "loading");
    start("t1");
    await asksFor(1);
    await flush();
    expect(said()).toEqual([]);
    clock.pass(LOADING_SAID_MS);
    await flush();
    const on = { type: "loading", turnId: "t1", loading: true };
    expect(said()).toEqual([on]);
    answers[0]!(TOOLS);
    await acp.next("session/prompt");
    expect(said()).toEqual([on, { ...on, loading: false }]);
  });

  it("#5810: a wait of less than that isn't told, nor one for anything else", async () => {
    const { acp, answers, clock, heard, start, asksFor } = await loading();
    start("t1");
    await asksFor(1);
    await flush();
    answers[0]!(TOOLS);
    await acp.next("session/prompt");
    clock.pass(LOADING_SAID_MS);
    await flush();
    expect(heard.events.filter(({ type }) => type === "loading")).toEqual([]);
    let answer!: (rules: unknown) => void;
    const slow = new Promise((resolve) => (answer = resolve));
    const other = await open({ tools: () => new Promise(() => {}), says: () => slow });
    void other.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await vi.waitFor(() => expect(other.asked.length).toBeGreaterThan(0));
    await flush();
    other.clock.pass(LOADING_SAID_MS);
    await flush();
    expect(other.heard.events.filter(({ type }) => type === "loading")).toEqual([]);
    answer(undefined);
  });

  it("#5810: Stop ends that wait at once, and OpenCode goes on loading", async () => {
    const { acp, acps, answers, session, heard, start, asksFor } = await loading();
    const ended = heard.ended("t1");
    start("t1");
    await asksFor(1);
    await flush();
    await session.interruptTurn();
    expect(await ended).toMatchObject({ outcome: "stopped" });
    start("t2");
    await flush();
    answers[0]!(TOOLS);
    await acp.next("session/prompt");
    expect([acps.length, answers.length]).toEqual([1, 1]);
  });

  it("#5810: that answer has as long as OpenCode runs, and any other only its time", async () => {
    const server = createServer((_, answer) => void setTimeout(() => answer.end("[1]"), 200));
    await new Promise<void>((resolve) => server.listen(0, LOCAL_HOST, resolve));
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;
    const short = AbortSignal.timeout(20);
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(short);
    onTestFinished(() => timeout.mockRestore());
    const asks = [false, true].map((untilItEnds) =>
      askLocal({ port }, "/tools", undefined, untilItEnds),
    );
    expect(await Promise.all(asks)).toEqual([undefined, [1]]);
  });

  it("#5810: one a person added, loaded late, is left out from the next start on", async () => {
    const { acps, answers, bindings, start, asksFor } = await loading();
    start("t1");
    await asksFor(1);
    answers[0]!([...TOOLS, "weather"]);
    await asksFor(2);
    expect(acps).toHaveLength(2);
    answers[1]!([...TOOLS, "weather"]);
    await acps[1]!.next("session/prompt");
    expect(acps[0]!.sentOf("session/prompt")).toEqual([]);
    const { permission } = bindings().agent![OPENCODE_ASKING_AGENT]!;
    expect(decided(rulesOf(permission), "weather", "*")).toBe("deny");
  });

  it("#5810: an OpenCode that says nothing of its rules isn't waited for, and ends", async () => {
    const tools = () => new Promise(() => {});
    const { asked, heard, failureOf } = await open({ tools, says: () => undefined });
    expect(await failureOf("t1")).toEqual(NOT_TAKEN);
    expect(asked).toHaveLength(RULES_TRIES);
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
  });

  it.each([
    ["says so when the person has plugins", ["one"], { withoutPlugins: true }],
    ["says nothing of plugins when there are none", [], {}],
  ])("#5080: a turn that needs a sign-in %s", async (_, plugin, more) => {
    const { acps, session, heard } = await open({ theirs: () => ({ plugin }) });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acps.at(-1)!.next("session/prompt")).fail(-32000, "Authentication required");
    const { failure } = (await heard.ended("t1")) as { failure: unknown };
    expect(failure).toEqual({
      ...{ kind: "auth_required", choice: expect.any(String) },
      ...{ message: "Authentication required", ...more },
    });
  });

  it("#5080: the person's plugins aren't loaded, and stay with full access", () => {
    expect(ENV("ask")).toMatchObject({ OPENCODE_PURE: "1" });
    expect(ENV("full-access")).not.toHaveProperty("OPENCODE_PURE");
  });
});

describe("each message of a bot that asks first on OpenCode", () => {
  it.each(["build", "mine"])(
    "#5080: goes to Clawtrate's own agent in a chat taken up on %s, once OpenCode says it is on it",
    async (current) => {
      const { acp, session, asked } = await open({ current, resume: true });
      await session.startTurn({ turnId: "t1", text: "hi", files: [] });
      await acp.next("session/prompt");
      expect(acp.sentOf(SET)).toMatchObject([
        { params: { configId: "mode", value: OPENCODE_ASKING_AGENT } },
      ]);
      expect(asked).toEqual(["/agent?directory=%2Fwork"]);
    },
  );

  it("#5080: changes nothing in a chat that is on it, and asks again before the next", async () => {
    const { acp, session, heard, asked } = await open();
    for (const turnId of ["t1", "t2"]) {
      await session.startTurn({ turnId, text: "hi", files: [] });
      (await acp.next("session/prompt")).answer({ stopReason: "end_turn" });
      await heard.ended(turnId);
    }
    expect(acp.sentOf(SET)).toEqual([]);
    expect(asked).toHaveLength(2);
  });

  const LEFT = { sessionUpdate: "current_mode_update", currentModeId: "mine" };
  it("#5080: goes to it again after OpenCode left it between two messages", async () => {
    const { acp, session, heard } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    acp.update(LEFT);
    await session.startTurn({ turnId: "t2", text: "hi", files: [] });
    await acp.next("session/prompt");
    expect(acp.sentOf(SET)).toMatchObject([
      { params: { configId: "mode", value: OPENCODE_ASKING_AGENT } },
    ]);
  });

  it.each([
    ["mode", LEFT],
    ["settings", { sessionUpdate: "config_option_update", configOptions: modes("mine") }],
  ])("#5080: ends once OpenCode's %s say another agent works on it", async (_, update) => {
    const { acp, session, heard } = await open();
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await acp.next("session/prompt");
    acp.update(update);
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: {
        kind: "other",
        rulesLeft: true,
        message:
          "OpenCode stopped following the rules for Ask before changes, so this run ended. Send your message again.",
      },
    });
    expect(acp.sentOf("session/cancel")).toHaveLength(1);
  });

  it("#5080: isn't sent when OpenCode doesn't offer that agent, doesn't say it is on it, or refuses it", async () => {
    const without = await open({ current: "mine", names: ["build", "mine"] });
    expect(await without.failureOf("t1")).toEqual(NOT_TAKEN);
    expect(without.acp.sentOf(SET)).toEqual([]);
    const silent = await open({ current: "mine" });
    silent.acp.on(SET, (call) => call.answer({}));
    expect(await silent.failureOf("t1")).toEqual(NOT_TAKEN);
    const refusing = await open({ current: "mine" });
    refusing.acp.on(SET, (call) => call.fail(-32602, "no such mode"));
    expect(await refusing.failureOf("t1")).toEqual(NOT_TAKEN);
    for (const { acp } of [without, silent, refusing])
      expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("#5080: isn't sent when that agent runs by other rules, also in a chat under way", async () => {
    const { acp, session, heard, failureOf } = await open({
      says: (nth, agents) => (nth === 1 ? agents : []),
    });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    (await acp.next("session/prompt")).answer({ stopReason: "end_turn" });
    await heard.ended("t1");
    expect(await failureOf("t2")).toEqual(NOT_TAKEN);
    // The program ends with it, so the next message starts one that reads its settings anew.
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    expect(acp.sentOf("session/prompt")).toHaveLength(1);
  });

  it("#5080: isn't sent in a conversation with rules of its own, of another folder, or that OpenCode doesn't show", async () => {
    const rule = { permission: "webfetch", pattern: "*", action: "allow" };
    const elsewhere = { ...CHAT, directory: "/other" };
    for (const chat of [{ ...CHAT, permission: [rule] }, elsewhere, null]) {
      const { acp, failureOf } = await open({ chat, resume: true });
      expect(await failureOf("t1")).toEqual(NOT_TAKEN);
      expect(acp.sentOf("session/prompt")).toEqual([]);
    }
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["an error", { name: "UnknownError", data: {} }],
    ["no agents", { permission: {} }],
  ])("#5080: isn't sent when OpenCode says %s of the settings it runs by", async (_, answer) => {
    const { acps, failureOf } = await open({ config: () => answer });
    expect(await failureOf("t1")).toEqual(NOT_TAKEN);
    for (const acp of acps) expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("#5080: says before each message goes that the bot has no helpers", async () => {
    const { acp, session, heard } = await open();
    const without = { type: "notice", notice: { kind: "asks_without", parts: ["helpers"] } };
    expect(heard.of("notice")).toEqual([]);
    for (const [n, turnId] of ["t1", "t2"].entries()) {
      await session.startTurn({ turnId, text: "hi", files: [] });
      const prompt = await acp.next("session/prompt");
      expect(heard.of("notice")).toEqual(Array(n + 1).fill(without));
      prompt.answer({ stopReason: "end_turn" });
      await heard.ended(turnId);
    }
    const free = await open({ permissionMode: "full-access" });
    await free.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await free.acp.next("session/prompt");
    const refused = await open({ says: () => [] });
    await refused.failureOf("t1");
    for (const other of [free, refused]) expect(other.heard.of("notice")).toEqual([]);
  });

  it("#5080: asks OpenCode for the chat's own folder", () => {
    const { paths, loaded } = OPENCODE.rulesInForce!;
    for (const path of [...paths("/my work", "s/1"), loaded("/my work")])
      expect(path).toMatch(
        /^\/(?:agent|config|experimental\/tool\/ids|session\/s%2F1)\?directory=%2Fmy%20work$/u,
      );
  });

  it("#5080: waits for OpenCode to say its rules, and isn't sent when it never does", async () => {
    const late = await open({
      says: (nth, agents) => (nth === RULES_TRIES ? agents : undefined),
    });
    await late.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await late.acp.next("session/prompt");
    const never = await open({ says: () => undefined });
    expect(await never.failureOf("t1")).toEqual(NOT_TAKEN);
    expect(never.asked).toHaveLength(RULES_TRIES);
    expect(never.acp.sentOf("session/prompt")).toEqual([]);
  });

  it("#5080: isn't sent once Stop was pressed while OpenCode was asked for its rules", async () => {
    let answer = (_: unknown) => {};
    const { acp, session, heard } = await open({
      says: (_, agents) => new Promise((resolve) => (answer = () => resolve(agents))),
    });
    const starting = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const stopping = session.interruptTurn();
    answer(undefined);
    await Promise.all([starting, stopping]);
    expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
    expect(acp.sentOf("session/prompt")).toEqual([]);
  });

  it("#5080: goes to the agent the chat is on for a bot with full access, with nothing asked", async () => {
    const { acp, session, asked } = await open({ current: "mine", permissionMode: "full-access" });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await acp.next("session/prompt");
    expect(acp.sentOf(SET)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("#5080: goes on with the person's agent once the bot has full access, and with its own once it asks first again", async () => {
    // The chat is on the agent of its last message, also once OpenCode has none of that name.
    const names = ["mine", "build"];
    const freely = { permissionMode: "full-access", resume: true } as const;
    const gone = await open({ ...freely, current: OPENCODE_ASKING_AGENT, names });
    await gone.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await gone.acp.next("session/prompt");
    expect(gone.acp.sentOf(SET)).toMatchObject([{ params: { configId: "mode", value: "mine" } }]);
    const again = await open({ current: "mine", resume: true });
    await again.session.startTurn({ turnId: "t2", text: "hi", files: [] });
    await again.acp.next("session/prompt");
    expect(again.acp.sentOf(SET)).toMatchObject([
      { params: { configId: "mode", value: OPENCODE_ASKING_AGENT } },
    ]);
  });
});

describe("a question about reading a file, for a bot that asks first on OpenCode", () => {
  const options = [
    { optionId: "once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
  ];
  const question = (toolCallId: string) => ({
    sessionId: SESSION,
    toolCall: { toolCallId, title: "read", kind: "read", status: "pending", rawInput: {} },
    options,
  });
  /** One of the questions OpenCode lists as open. */
  const listed = (callID: string, pattern: string, more: object = {}) => ({
    ...{ id: `per_${callID}`, sessionID: SESSION, permission: "read", patterns: [pattern] },
    ...{ metadata: {}, tool: { messageID: "m", callID }, ...more },
  });
  const begin = async (
    list: unknown,
    {
      permissionMode = "ask",
      place = { worktree: "/" },
      wait,
    }: { permissionMode?: PermissionMode; place?: unknown; wait?: Promise<void> } = {},
  ) => {
    const port: string[] = [];
    const it = await open({
      permissionMode,
      port: async (path, body) => {
        port.push(body ? `${path} ${JSON.stringify(body)}` : path);
        await wait;
        if (path === "/permission?directory=%2Fwork") return list;
        return path === "/path?directory=%2Fwork" ? place : true;
      },
    });
    await it.session.startTurn({ turnId: "t1", text: "hi", files: [] });
    const prompt = await it.acp.next("session/prompt");
    const asks = (params: object, id = 1) => it.acp.ask("session/request_permission", params, id);
    const cards = () => it.heard.of("request").map((each) => each.prompt);
    const unsaid = () =>
      it.heard.of("notice").filter(({ notice }) => notice.kind === "file_unsaid").length;
    const refused = () => port.filter((each) => each.includes("reply"));
    return { ...it, prompt, asks, cards, unsaid, refused, port };
  };
  const REFUSED = { result: { outcome: { outcome: "cancelled" } } };

  it.each([
    ["the root", "/", "work/.env", "/work/.env"],
    ["the project's folder", "/work", "b/.env", "/work/b/.env"],
    ["a folder beside it", "/work", "../else/.env", "/else/.env"],
  ])("#5080: says the file OpenCode has for it, from %s", async (_, worktree, pattern, file) => {
    const others = [listed("c2", "x.env"), listed("c1", "x.env", { sessionID: "ses_other" })];
    const it = await begin([...others, listed("c1", pattern)], { place: { worktree } });
    void it.asks(question("c1"));
    await flush();
    expect(it.cards()).toEqual([`Read ${file}`]);
    expect(it.acp.answered(1)).toBe(false);
    expect(it.refused()).toEqual([]);
    await it.session.respond({ requestId: "acp:1", answer: { optionId: "allow_once" } });
    expect(it.acp.answered(1)).toBe(true);
  });

  it("#5080: two at once each say their own", async () => {
    const it = await begin([listed("c1", "work/.env"), listed("c2", "work/b/.env")]);
    void it.asks(question("c2"), 1);
    void it.asks(question("c1"), 2);
    await flush();
    expect(it.cards()).toEqual(["Read /work/b/.env", "Read /work/.env"]);
  });

  it("#5080: says what it reads of a tool server as it stands", async () => {
    const more = { metadata: { server: "shelf", uri: "note://a.env" } };
    const it = await begin([listed("c1", "mcp:shelf:note://a.env", more)]);
    void it.asks(question("c1"));
    await flush();
    expect(it.cards()).toEqual(["Read mcp:shelf:note://a.env"]);
  });

  const once = [listed("c1", "work/.env")];
  it.each<[string, unknown, { place?: unknown; asks?: object; told?: boolean }?]>([
    ["isn't in its list", [listed("c2", "work/.env")]],
    ["is of another chat", [listed("c1", "work/.env", { sessionID: "ses_other" })]],
    ["is there twice", [...once, listed("c1", "work/b.env")], { told: true }],
    ["is of several files", [listed("c1", "", { patterns: ["a.env", "b.env"] })], { told: true }],
    ["is of no file", [listed("c1", "", { patterns: [] })], { told: true }],
    ["isn't of a read", [listed("c1", "work/.env", { permission: "edit" })], { told: true }],
    ["is of a file that can't be shown", [listed("c1", "work/\u202E.env")], { told: true }],
    ["is of one too long to show", [listed("c1", `${"a".repeat(1100)}.env`)], { told: true }],
    ["comes with no root", once, { place: null, told: true }],
    ["doesn't come", undefined],
    ["is asked with no chat", once, { asks: { sessionId: undefined } }],
    ["can't be answered", [], { asks: { options: [] } }],
  ])("#5080: is refused when the one OpenCode has %s", async (_, list, more = {}) => {
    const it = await begin(list, "place" in more ? { place: more.place } : {});
    expect(await it.asks({ ...question("c1"), ...more.asks })).toMatchObject(REFUSED);
    expect(it.cards()).toEqual([]);
    expect(it.unsaid()).toBe(1);
    const told = `/permission/per_c1/reply?directory=%2Fwork ${JSON.stringify({
      reply: "reject",
      message:
        "It couldn't be told which file this is, so it wasn't read. Tell the person which file you need: they can name it in the chat or attach it.",
    })}`;
    expect(it.refused()).toEqual(more.told ? [told] : []);
  });

  it.each(["is stopped", "ends", "goes on with the read"])(
    "#5080: is no card when the run %s while OpenCode is asked",
    async (how) => {
      let answer = () => {};
      const wait = new Promise<void>((resolve) => (answer = resolve));
      const it = await begin(once, { wait });
      const asked = it.asks(question("c1"));
      await flush();
      if (how === "is stopped") void it.session.interruptTurn();
      else if (how === "ends") it.prompt.answer({ stopReason: "end_turn" });
      else
        it.acp.update({
          ...{ sessionUpdate: "tool_call_update", toolCallId: "c1" },
          status: "completed",
        });
      if (how === "goes on with the read")
        expect(await it.heard.ended("t1")).toMatchObject({
          failure: {
            message: "OpenCode's question could no longer be answered, so its run ended.",
          },
        });
      answer();
      if (how !== "goes on with the read") expect(await asked).toMatchObject(REFUSED);
      await flush();
      expect(it.cards()).toEqual([]);
      expect(it.unsaid()).toBe(0);
    },
  );

  it("#5080: a bot with full access is asked as before", async () => {
    const it = await begin(once, { permissionMode: "full-access" });
    void it.asks(question("c1"));
    await flush();
    expect(it.cards()).toEqual(["read"]);
    expect(it.port).toEqual([]);
  });
});

const FAKE = fileURLToPath(new URL("./fake-opencode.mjs", import.meta.url));

const overPort = async (env: Record<string, string>) => {
  chmodSync(FAKE, 0o755);
  const ends: Promise<unknown>[] = [];
  onTestFinished(async () => void (await Promise.all(ends)));
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1",
    programPath: FAKE,
    start: (launch) =>
      spawnCodex(launch, ((...args: Parameters<typeof spawn>) => {
        const child = spawn(...args);
        ends.push(new Promise((resolve) => child.once("close", resolve)));
        return child;
      }) as typeof spawn),
  });
  const session = await adapter.openSession({
    cwd: realpathSync(fileURLToPath(new URL(".", import.meta.url))),
    instructions: "",
    env: { PATH: process.env.PATH ?? "", ...env },
    model: "local/small",
    permissionMode: "ask",
  });
  onTestFinished(() => session.close());
  return { session, heard: new Heard(session) };
};

it.each([
  ["runs by the rules it was given", {}, { outcome: "finished" }],
  ["says other rules", { FAKE_RULE_AFTER: "bash" }, { outcome: "failed", failure: NOT_TAKEN }],
])("#5080: a program that %s, over its own port", async (_, env, end) => {
  const { session, heard } = await overPort(env);
  await session.startTurn({ turnId: "t1", text: "hi", files: [] });
  expect(await heard.ended("t1")).toMatchObject(end);
});

it("#5080: a question about a file says which over the program's own port", async () => {
  const { session, heard } = await overPort({ FAKE_ROOT: "/", FAKE_PATTERN: "work/.env" });
  await session.startTurn({ turnId: "t1", text: "reads a file", files: [] });
  await vi.waitFor(() => expect(heard.of("request")).toHaveLength(1));
  const [{ id, prompt }] = heard.of("request") as [RequestEvent];
  expect(prompt).toBe("Read /work/.env");
  await session.respond({ requestId: id, answer: { optionId: "decline" } });
  expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
});

it("#5080: the bot is told of a refused question over the program's own port", async () => {
  const { session, heard } = await overPort({});
  await session.startTurn({ turnId: "t1", text: "reads a file", files: [] });
  expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
  expect(heard.of("message").at(-1)!.text).toBe(
    "reject: It couldn't be told which file this is, so it wasn't read. Tell the person which file you need: they can name it in the chat or attach it.",
  );
});

it.each([
  ["with full access", "full-access", "allow"],
  ["asking before changes", "ask", "ask"],
] as const)(
  "#6589: OpenCode holds a command that deletes another folder until the person answers: %s",
  async (_, permissionMode, rule) => {
    const { command, deletes, there } = otherFolder();
    // It can't be made to ask about commands alone.
    const adapter = new AcpAdapter({ agent: OPENCODE, version: "1" });
    const base = { cwd: "/work", instructions: "", env: {}, model: "local/small", permissionMode };
    await expect(adapter.openSession({ ...base, askFirst: ["shell"] })).rejects.toMatchObject({
      name: "RulesNotHeldError",
    });
    const current = permissionMode === "ask" ? OPENCODE_ASKING_AGENT : "build";
    const { acp, bindings, session, heard } = await open({ permissionMode, current });
    await session.startTurn({ turnId: "t1", text: "Tidy up", files: [] });
    await acp.next("session/prompt");
    expect(bindings().agent![current]!.permission!.bash).toBe(rule);
    if (rule === "allow") {
      deletes();
      await flush();
      expect([heard.of("request"), there()]).toEqual([[], GONE]);
      return;
    }
    const asked = {
      sessionId: SESSION,
      toolCall: { toolCallId: "c1", title: command, kind: "execute", status: "pending" },
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    };
    const answered = acp.ask("session/request_permission", asked, 7);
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
