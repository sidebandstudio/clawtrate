// The agent of OpenCode's a bot that asks first runs as: the binding's own, in every message, by
// the bot's rules. Scripted, and over a made-up program: no OpenCode and no model runs here.

import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { PermissionMode, TurnEndedEvent } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import type { LocalAccess } from "../../src/acp/local-access.ts";
import {
  OPENCODE,
  OPENCODE_ASKING_AGENT,
  OPENCODE_BINDING_VARIABLE,
  openCodeBinding,
  openCodeRulesInForce,
} from "../../src/acp/opencode.ts";
import { RULES_TRIES } from "../../src/acp/session.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import { configSent } from "./opencode-answers.ts";
import { CONFIG, Heard, ManualClock, ScriptedAcp, SESSION } from "./scripted.ts";

type Rules = Record<string, string | Record<string, string>>;
interface Settings {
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
/** A conversation as OpenCode gives it, with rules of its own or none. */
const CHAT = { id: SESSION, title: "hi", directory: "/work" };
const inForce = (agents: unknown, env: Readonly<Record<string, string>>, chat: unknown = CHAT) =>
  openCodeRulesInForce([agents, chat, configOf({}, env)], { cwd: "/work", env });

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
    expect(openCodeRulesInForce([agents, CHAT, configOf(theirs, env)], { cwd: "/work", env })).toBe(
      true,
    );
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
      expect(inForce(agents, env, { ...CHAT, permission })).toBe(true);
    for (const chat of [null, [], "no", {}]) expect(inForce(agents, env, chat)).toBeUndefined();
  });

  it("#5080: doesn't count as by its rules in a conversation of another folder, whatever its name", () => {
    const env = ENV("ask");
    const agents = agentsOf({}, env);
    const folder = tempDir("asks-first-");
    mkdirSync(join(folder, "work"));
    symlinkSync(join(folder, "work"), join(folder, "same"));
    const isFor = (cwd: string, directory?: string) =>
      openCodeRulesInForce([agents, { ...CHAT, directory }, configOf({}, env)], { cwd, env });
    expect(isFor("/work", "/other")).toBe(false);
    expect(isFor("/work")).toBe(false);
    expect(isFor(join(folder, "same"), realpathSync(join(folder, "work")))).toBe(true);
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
    expect(inForce(withRules([allow, ...own.permission]), env)).toBe(true);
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
  theirs = () => ({}),
  config = (answer) => answer,
  says,
}: {
  current?: string;
  names?: string[];
  permissionMode?: PermissionMode;
  resume?: boolean;
  /** What it answers of the conversation. */
  chat?: unknown;
  /** The person's own settings, as its `nth` start reads them, once. */
  theirs?: (nth: number) => Settings;
  /** What it answers of its settings. */
  config?: (answer: unknown) => unknown;
  /** What it answers of its agents the `nth` time. */
  says?: (nth: number, agents: unknown) => unknown;
} = {}) {
  /** One for each start. */
  const started = (): ScriptedAcp => {
    let settings: Record<string, unknown>[] = modes(current, names);
    const setup = () => ({ sessionId: SESSION, configOptions: settings });
    return new ScriptedAcp()
      .on("session/new", (call) => call.answer(setup()))
      .on("session/load", (call) => call.answer(setup()))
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
    clock: new ManualClock(),
    start: (launch) => {
      env = launch.env;
      const acp = started();
      acps.push(acp);
      read = theirs(acps.length);
      return acp.process;
    },
    askLocal: async (_: LocalAccess, path: string) => {
      if (path === `/session/${SESSION}?directory=%2Fwork`) return chat;
      if (path === "/config?directory=%2Fwork") return config(configOf(read, env));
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
  return { acp: acps[0]!, acps, bindings, session, heard, asked, failureOf };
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

  it("#5080: isn't sent in a conversation with rules of its own, or that OpenCode doesn't show", async () => {
    const rule = { permission: "webfetch", pattern: "*", action: "allow" };
    for (const chat of [{ ...CHAT, permission: [rule] }, null]) {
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
    for (const path of OPENCODE.rulesInForce!.paths("/my work", "s/1"))
      expect(path).toMatch(/^\/(?:agent|config|session\/s%2F1)\?directory=%2Fmy%20work$/u);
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

const FAKE = fileURLToPath(new URL("./fake-opencode.mjs", import.meta.url));

it.each([
  ["runs by the rules it was given", {}, { outcome: "finished" }],
  ["says other rules", { FAKE_RULE_AFTER: "bash" }, { outcome: "failed", failure: NOT_TAKEN }],
])("#5080: a program that %s, over its own port", async (_, env, end) => {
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
  const heard = new Heard(session);
  await session.startTurn({ turnId: "t1", text: "hi", files: [] });
  expect(await heard.ended("t1")).toMatchObject(end);
});
