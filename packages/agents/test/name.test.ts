// A task's name from each adapter's own program. Nothing is started: each test gives a stand-in
// for the function that starts a program and looks at what it was asked to start.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CLAUDE_NAME_MODEL } from "../src/claude/launch.ts";
import { CODEX_LIGHT_FAMILIES, CODEX_NO_TOOLS } from "../src/codex/launch.ts";
import {
  ClaudeAdapter,
  CodexAdapter,
  type ProgramCall,
  type ProgramResult,
  type StartProgram,
} from "../src/index.ts";
import { NAME_INSTRUCTIONS } from "../src/name.ts";
import { claude } from "./claude/harness.ts";

afterAll(() => claude.remove());

const SECRET = "sk-secret-value-123";

/** What one stand-in program does: print and exit, fail to start, or never end. */
type Outcome = ProgramResult | "cannot start" | "never ends";

/** Whether a call is the one that lists the person's tool servers. */
const isList = (call: ProgramCall) => call.args.includes("list");

/**
 * A starter that records each call and each stop. A tool-server list plays `list`; every other
 * call plays the next of `outcomes`, the last one again once they run out.
 */
function standIn(outcomes: Outcome | Outcome[], list: Outcome = { code: 0, stdout: "[]" }) {
  const queue = Array.isArray(outcomes) ? [...outcomes] : [outcomes];
  const calls: ProgramCall[] = [];
  const stops: number[] = [];
  const start: StartProgram = (call) => {
    const index = calls.push(call) - 1;
    const outcome = isList(call) ? list : queue.length > 1 ? queue.shift()! : queue[0]!;
    const ended =
      outcome === "cannot start"
        ? Promise.reject(new Error(`spawn failed with ${SECRET}`))
        : outcome === "never ends"
          ? new Promise<never>(() => {})
          : Promise.resolve(outcome);
    return { ended, stop: () => void stops.push(index) };
  };
  return { start, calls, stops, named: () => calls.filter((call) => !isList(call)) };
}

const claudeJson = (result: string) =>
  JSON.stringify({ type: "result", subtype: "success", is_error: false, result });

/** No administrator's tool-server file: a path where nothing is. */
const NO_MANAGED_FILE = join(claude.dir, "managed-mcp.json");

const ADAPTERS = {
  claude: {
    adapter: (start: StartProgram) =>
      new ClaudeAdapter({
        startProgram: start,
        claudePath: claude.path,
        managedToolServersPath: NO_MANAGED_FILE,
      }),
    answer: claudeJson,
  },
  codex: {
    adapter: (start: StartProgram) => new CodexAdapter({ version: "1.0.0", startProgram: start }),
    answer: (text: string) => `${text}\n`,
  },
};

const env = { PATH: claude.dir, HOME: "/nonexistent", TOKEN: SECRET };
const input = { text: "Person: why does login fail?", env, cwd: "/bots/ada" };
/** What each program's call runs with besides. */
const MORE = {
  claude: {
    CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  },
  codex: {},
};

const CLAUDE_ARGS = [
  "-p",
  "--output-format",
  "json",
  "--model",
  CLAUDE_NAME_MODEL,
  "--tools",
  "",
  "--settings",
  '{"disableAllHooks":true,"fastMode":false}',
  "--disable-slash-commands",
  "--system-prompt",
  NAME_INSTRUCTIONS,
  "--no-session-persistence",
  "--strict-mcp-config",
  "--permission-mode",
  "dontAsk",
];

describe("a task's name under a subscription", () => {
  const VARIABLES = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" } as const;
  it.each(["claude", "codex"] as const)(
    "%s's call runs with its home variable set to the subscription's, and unset for the default",
    async (kind) => {
      const { adapter, answer } = ADAPTERS[kind];
      const home = "/tmp/name-test-home";
      const named = standIn({ code: 0, stdout: answer("Login failure") });
      await expect(adapter(named.start).nameTask({ ...input, home })).resolves.toBe(
        "Login failure",
      );
      // Every call, a list of the tool servers included, runs under that home.
      expect(named.calls.map((call) => call.env)).toEqual(
        named.calls.map(() => ({ ...env, ...MORE[kind], [VARIABLES[kind]]: home })),
      );
      const plain = standIn({ code: 0, stdout: answer("Login failure") });
      await adapter(plain.start).nameTask(input);
      expect(plain.calls.map((call) => call.env)).toEqual(
        plain.calls.map(() => ({ ...env, ...MORE[kind] })),
      );
    },
  );
});

describe("#8797: a task's name costs what naming needs", () => {
  it("asks Claude Code without its own instructions, the person's and the bot's", async () => {
    const { start, calls } = standIn({ code: 0, stdout: claudeJson("Login failure") });
    await ADAPTERS.claude.adapter(start).nameTask(input);
    const { args, env: given } = calls[0]!;
    expect(args[args.indexOf("--system-prompt") + 1]).toBe(NAME_INSTRUCTIONS);
    expect(given).toMatchObject({
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    });
  });

  it("asks Codex without its tools", async () => {
    const { start, named } = standIn({ code: 0, stdout: "Login failure\n" });
    await ADAPTERS.codex.adapter(start).nameTask(input);
    expect(named()[0]?.args.join("\n")).toContain(CODEX_NO_TOOLS.join("\n"));
    expect(named()[0]?.args).toContain("features.image_generation=false");
  });
});

describe("a task's name from the Claude Code program", () => {
  it("is one print-mode call with no tools, nothing saved and no tool server", async () => {
    const { start, calls, stops } = standIn({ code: 0, stdout: claudeJson("Login failure") });
    await expect(ADAPTERS.claude.adapter(start).nameTask(input)).resolves.toBe("Login failure");
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call).toMatchObject({ command: claude.path, cwd: "/bots/ada" });
    expect(call?.env).toEqual({ ...env, ...MORE.claude });
    expect(call?.args).toEqual(CLAUDE_ARGS);
    expect(call?.stdin).toContain("Person: why does login fail?");
    expect(stops).toEqual([0]);
  });

  it("stays on its fixed small model whatever the bot runs", async () => {
    const { start, calls } = standIn({ code: 0, stdout: claudeJson("Login failure") });
    const models = [{ id: "claude-opus-5-5", isDefault: true, efforts: ["low"] }];
    const bot = { ...input, model: "claude-opus-5-5", models };
    await expect(ADAPTERS.claude.adapter(start).nameTask(bot)).resolves.toBe("Login failure");
    expect(calls[0]?.args).toEqual(CLAUDE_ARGS);
  });

  it("fails when the call reports an error instead of a result", async () => {
    const stdout = JSON.stringify({ type: "result", is_error: true, result: "Not logged in" });
    const { start } = standIn({ code: 0, stdout });
    await expect(ADAPTERS.claude.adapter(start).nameTask(input)).rejects.toThrow("gave no name");
  });

  it("leaves out --strict-mcp-config where an administrator's file decides the tool servers", async () => {
    const managed = join(claude.dir, "managed-present.json");
    writeFileSync(managed, "{}");
    const { start, calls } = standIn({ code: 0, stdout: claudeJson("Login failure") });
    const adapter = new ClaudeAdapter({
      startProgram: start,
      claudePath: claude.path,
      managedToolServersPath: managed,
    });
    await expect(adapter.nameTask(input)).resolves.toBe("Login failure");
    expect(calls[0]?.args).toEqual(CLAUDE_ARGS.filter((arg) => arg !== "--strict-mcp-config"));
  });

  it("asks once more without --no-session-persistence when the version refuses it", async () => {
    const refused = {
      code: 1,
      stdout: "",
      stderr: "error: unknown option '--no-session-persistence'\n",
    };
    const { start, calls, stops } = standIn([refused, { code: 0, stdout: claudeJson("Login") }]);
    await expect(ADAPTERS.claude.adapter(start).nameTask(input)).resolves.toBe("Login");
    expect(calls.map((call) => call.args)).toEqual([
      CLAUDE_ARGS,
      CLAUDE_ARGS.filter((arg) => arg !== "--no-session-persistence"),
    ]);
    expect(stops).toEqual([0, 1]);
  });

  it("asks only once when it fails for another reason", async () => {
    const { start, calls } = standIn({ code: 1, stdout: "", stderr: "error: not logged in" });
    await expect(ADAPTERS.claude.adapter(start).nameTask(input)).rejects.toThrow(
      "ended with code 1",
    );
    expect(calls).toHaveLength(1);
  });
});

const CODEX_LIST_ARGS = [
  "-c",
  "features.connectors=false",
  "-c",
  "features.plugins=false",
  "-c",
  "features.apps=false",
  "mcp",
  "list",
  "--json",
];

/** The exec's arguments, with what turns `servers` off where the person's servers go. */
const codexArgs = (servers: string[] = []) => [
  "exec",
  ...servers,
  "--ephemeral",
  "--skip-git-repo-check",
  "-s",
  "read-only",
  "-c",
  'model_reasoning_effort="low"',
  "-c",
  'service_tier="default"',
  "-c",
  "features.codex_hooks=false",
  "-c",
  "features.hooks=false",
  "-c",
  "notify=[]",
  ...CODEX_NO_TOOLS,
  "-",
];
const NO_PLUGIN_ARGS = CODEX_LIST_ARGS.slice(0, 6);

describe("a task's name from the Codex program", () => {
  it("is one ephemeral exec in a read-only sandbox with no hooks, plugins or apps", async () => {
    const { start, calls, stops, named } = standIn({ code: 0, stdout: "Login failure\n" });
    await expect(ADAPTERS.codex.adapter(start).nameTask(input)).resolves.toBe("Login failure");
    expect(calls.map((call) => call.args)).toEqual([
      CODEX_LIST_ARGS,
      ["exec", ...NO_PLUGIN_ARGS, ...codexArgs().slice(1)],
    ]);
    const [call] = named();
    expect(call).toMatchObject({ command: "codex", cwd: "/bots/ada" });
    expect(call?.env).toEqual(env);
    expect(call?.args.join(" ")).not.toContain("mcp_servers");
    // The person's default model: a fixed one may not run on their sign-in.
    expect(call?.args).not.toContain("--model");
    expect(call?.stdin).toContain("Person: why does login fail?");
    expect(calls[0]).toMatchObject({ cwd: "/bots/ada", env, stdin: "" });
    expect(stops).toEqual([0, 1]);
  });

  it("turns off each of the person's enabled tool servers by name for the call", async () => {
    const listed = JSON.stringify([
      { name: "github", enabled: true },
      { name: "docs.search", enabled: true },
      { name: "off", enabled: false },
    ]);
    const { start, named } = standIn(
      { code: 0, stdout: "Login failure\n" },
      { code: 0, stdout: listed },
    );
    await expect(ADAPTERS.codex.adapter(start).nameTask(input)).resolves.toBe("Login failure");
    expect(named()[0]?.args).toEqual([
      "exec",
      "-c",
      'mcp_servers={"github"={enabled=false},"docs.search"={enabled=false}}',
      ...NO_PLUGIN_ARGS,
      "-c",
      "mcp_servers.github.enabled=false",
      ...codexArgs().slice(1),
    ]);
  });

  // Codex's list as it gives it: no size or price, the largest model its default.
  const LISTED = [
    { id: "gpt-6.2-sol", isDefault: true, efforts: ["low", "medium", "max", "ultra"] },
    { id: "gpt-6.1-terra", isDefault: false, efforts: ["medium", "high"] },
    { id: "gpt-6-luna", isDefault: false, efforts: ["minimal", "low", "max"] },
    { id: "gpt-5.6-luna", isDefault: false, efforts: ["low"] },
  ];
  /** The model and effort the name call was started with. */
  const asked = async (more: Partial<typeof input & { model: string; models: typeof LISTED }>) => {
    const { start, named } = standIn({ code: 0, stdout: "Login failure\n" });
    await expect(ADAPTERS.codex.adapter(start).nameTask({ ...input, ...more })).resolves.toBe(
      "Login failure",
    );
    const args = named()[0]?.args ?? [];
    const value = (key: string) =>
      args.filter((arg) => arg.startsWith(`${key}=`)).map((arg) => arg.slice(key.length + 1));
    return { model: value("model"), effort: value("model_reasoning_effort") };
  };

  it("is asked of the list's first light model at its lowest effort, whatever the bot runs", async () => {
    expect(CODEX_LIGHT_FAMILIES).toEqual(["luna", "mini", "nano"]);
    // A bot on the largest model never names a task on it while a lighter one is listed.
    await expect(asked({ model: "gpt-6.2-sol", models: LISTED })).resolves.toEqual({
      model: ['"gpt-6-luna"'],
      effort: ['"minimal"'],
    });
    await expect(asked({ models: LISTED })).resolves.toEqual({
      model: ['"gpt-6-luna"'],
      effort: ['"minimal"'],
    });
    const mini = { id: "gpt-6-MINI", isDefault: false, efforts: ["low"] };
    await expect(asked({ model: "gpt-6.2-sol", models: [LISTED[0]!, mini] })).resolves.toEqual({
      model: ['"gpt-6-MINI"'],
      effort: ['"low"'],
    });
  });

  it("is asked of the bot's own model at its lowest effort when the list has no light one", async () => {
    const heavy = LISTED.slice(0, 2);
    await expect(asked({ model: "gpt-6.1-terra", models: heavy })).resolves.toEqual({
      model: ['"gpt-6.1-terra"'],
      effort: ['"medium"'],
    });
    // A bot on the program's default: no model named, the default's lowest effort.
    await expect(asked({ models: heavy })).resolves.toEqual({ model: [], effort: ['"low"'] });
    // A model that lists no effort is given none.
    const plain = [{ id: "gpt-6.2-sol", isDefault: true, efforts: [] }];
    await expect(asked({ model: "gpt-6.2-sol", models: plain })).resolves.toEqual({
      model: ['"gpt-6.2-sol"'],
      effort: [],
    });
  });

  it("is asked of the bot's own model, at low, when no list was read", async () => {
    await expect(asked({ model: "gpt-6.2-sol" })).resolves.toEqual({
      model: ['"gpt-6.2-sol"'],
      effort: ['"low"'],
    });
    await expect(asked({})).resolves.toEqual({ model: [], effort: ['"low"'] });
  });

  it.each<[string, Outcome]>([
    ["cannot be started", "cannot start"],
    ["ends with an error", { code: 1, stdout: "" }],
    ["prints no list", { code: 0, stdout: "not json" }],
  ])("#4320: Codex is asked for no name when the list of tool servers %s", async (_case, list) => {
    const { start, named } = standIn({ code: 0, stdout: "Login failure\n" }, list);
    const asked = ADAPTERS.codex.adapter(start).nameTask(input);
    const error: unknown = await asked.catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(SECRET);
    expect(named()).toEqual([]);
  });
});

describe.each(Object.entries(ADAPTERS))("a task's name from %s", (_kind, { adapter, answer }) => {
  it.each([
    ['"Fix the login page."', "Fix the login page"],
    ["“Login failure”!\nBecause the token expired.", "Login failure"],
    ["\n  'Deploy checklist'  \n", "Deploy checklist"],
    ["Fix\u0000 the \u001b[31mlogin\u001b[0m page‮", "Fix the login page"],
    ["Login failure\rBecause the token expired", "Login failure"],
    ["Login failure Because the token expired", "Login failure"],
    ['​"Login failure"​', "Login failure"],
    [
      "A name far longer than any task title should ever be allowed to become here",
      "A name far longer than any task title should ever be",
    ],
  ])("cleans %j to its first line without quotes or a full stop", async (said, name) => {
    const { start } = standIn({ code: 0, stdout: answer(said) });
    await expect(adapter(start).nameTask(input)).resolves.toBe(name);
  });

  it.each(["NOTHING_YET", "Nothing yet."])(
    "resolves with no name when it answers %j, and asks for that answer",
    async (said) => {
      const { start, named } = standIn({ code: 0, stdout: answer(said) });
      await expect(adapter(start).nameTask(input)).resolves.toBeUndefined();
      expect(named()[0]?.stdin).toContain("answer NOTHING_YET alone");
    },
  );

  it.each<[string, (said: (text: string) => string) => Outcome]>([
    ["an empty answer", () => ({ code: 0, stdout: "" })],
    ["only punctuation", (said) => ({ code: 0, stdout: said('"..."') })],
    ["a non-zero exit", () => ({ code: 1, stdout: `${SECRET} failed`, stderr: SECRET })],
    ["a program that cannot start", () => "cannot start"],
  ])("fails on %s and ends only the programs it started", async (_case, outcome) => {
    const { start, calls, stops, named } = standIn(outcome(answer));
    const error = await adapter(start)
      .nameTask(input)
      .then(
        () => undefined,
        (failed: unknown) => failed,
      );
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).not.toContain(SECRET);
    expect(JSON.stringify(error)).not.toContain(SECRET);
    expect((error as Error).cause).toBeUndefined();
    expect(named()).toHaveLength(1);
    // A program that never started has nothing to end; the stand-in is still told to.
    expect(stops).toEqual(calls.map((_call, index) => index));
  });

  it("fails once the deadline passes and ends the program", async () => {
    const { start, calls, stops } = standIn("never ends");
    await expect(adapter(start).nameTask({ ...input, deadlineMs: 5 })).rejects.toThrow(
      "gave no name in time",
    );
    expect(stops).toEqual(calls.map((_call, index) => index));
  });

  it("is ended by its signal, and ends the program it started", async () => {
    const { start, calls, stops, named } = standIn("never ends");
    const stop = new AbortController();
    const asked = adapter(start).nameTask({ ...input, signal: stop.signal });
    await expect.poll(() => named()).toHaveLength(1);
    expect(stops).toEqual(calls.slice(0, -1).map((_call, index) => index));
    stop.abort();
    await expect(asked).rejects.toThrow("was stopped");
    expect(stops).toEqual(calls.map((_call, index) => index));
  });

  it("starts nothing when its signal has already aborted", async () => {
    const { start, calls } = standIn({ code: 0, stdout: answer("Login") });
    const stop = new AbortController();
    stop.abort();
    await expect(adapter(start).nameTask({ ...input, signal: stop.signal })).rejects.toThrow(
      "was stopped",
    );
    expect(calls).toHaveLength(0);
  });

  it("does not hold the process open while it waits for its deadline", async () => {
    const timers: NodeJS.Timeout[] = [];
    const real = globalThis.setTimeout;
    const spy = ((...args: Parameters<typeof setTimeout>) => {
      const timer = real(...args);
      // The name call's deadlines; the test's own waits are shorter.
      if ((args[1] ?? 0) >= 10_000) timers.push(timer);
      return timer;
    }) as typeof setTimeout;
    globalThis.setTimeout = spy;
    const { start, named } = standIn("never ends");
    const stop = new AbortController();
    try {
      const asked = adapter(start).nameTask({ ...input, signal: stop.signal });
      await expect.poll(() => named()).toHaveLength(1);
      expect(timers.length).toBeGreaterThan(0);
      expect(timers.every((timer) => !timer.hasRef())).toBe(true);
      stop.abort();
      await asked.catch(() => {});
    } finally {
      globalThis.setTimeout = real;
    }
  });
});
