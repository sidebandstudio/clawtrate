// A look at an ACP agent's program: found as a session finds it; signed in or not, from
// `opencode auth list`; and, when the engine asks for them, its models from `opencode models`,
// with its own default as a session it opens with no model names it. The runs and the session's
// program are stand-ins; the program found is a file that nothing runs.
import { appendFileSync, chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  COULD_NOT_LOOK,
  type LookInput,
  type ProgramCall,
  type ProgramLaunch,
  type ProgramResult,
} from "../../src/index.ts";
import { AcpAdapter, LOOK_VERSION_DEADLINE_MS } from "../../src/acp/adapter.ts";
import type { LaunchHost } from "../../src/codex/launch.ts";
import { spawnProgram } from "../../src/name.ts";
import {
  OPENCODE,
  openCodeFree,
  openCodeModels,
  openCodeSignedIn,
} from "../../src/acp/opencode.ts";
import { freeModelLine, freePickLine } from "../../src/acp/opencode-free.ts";
import { CONFIG, flush, ScriptedAcp } from "./scripted.ts";

/** A folder with a file named like the program, which nothing runs. */
function withProgram(): string {
  const folder = tempDir("acp-look-");
  const path = join(folder, "opencode");
  writeFileSync(path, "#!/bin/sh\nexit 3\n");
  chmodSync(path, 0o755);
  return folder;
}

/** `opencode auth list` as OpenCode 1.19 prints it, with and without a provider. */
const SIGNED_IN =
  "\u001b[0m\n┌  Credentials \u001b[90m/somewhere/auth.json\n│\n●  Anthropic \u001b[90mapi\n│\n└  1 credentials\n\n";
const SIGNED_OUT =
  "\u001b[0m\n┌  Credentials \u001b[90m/somewhere/auth.json\n│\n└  0 credentials\n\n";
const BY_ENVIRONMENT = `${SIGNED_OUT}┌  Environment\n│\n●  Anthropic \u001b[90mANTHROPIC_API_KEY\n│\n└  1 environment variable\n`;

const LISTED = "opencode/big-pickle\nbravo/large\nbravo/small\n";
/** `opencode models opencode --verbose`, one model: its id, then what OpenCode knows of it. */
const told = (id: string, cost: unknown) =>
  `${id}\n${JSON.stringify({ id, options: { nested: {} }, cost }, null, 2)}\n`;
const NOTHING = { input: 0, output: 0, cache: { read: 0, write: 0 } };
const PRICED = told("opencode/big-pickle", NOTHING);

/** Its own model, as a session opened with none names it. */
const OWN = "bravo/large";

/** `opencode debug info`, with the plugins it lists. */
const info = (...plugins: string[]) =>
  `opencode version: 1.19.6\nos: Darwin 25.0.0 arm64\nterminal: unknown\nplugins:\n${plugins.length === 0 ? "none" : plugins.map((each) => `- ${each}`).join("\n")}\n`;

type Answer = ProgramResult | "never" | "throws";

/**
 * Its version, read before each start: not one of a look's own runs. `printed`, a run that fails
 * for none, or one that never ends for null.
 */
const versionRun = (call: ProgramCall, printed: string | null = "1.19.6\n") =>
  call.args[0] === "--version"
    ? {
        ended:
          printed === null
            ? new Promise<never>(() => {})
            : Promise.resolve({ code: printed === "" ? 1 : 0, stdout: printed }),
        stop() {},
      }
    : undefined;

/** A thinking level a session can offer, of the model it is on, with its middle level in force. */
const THINKING = {
  id: "variant",
  name: "Thinking",
  category: "thought_level",
  type: "select",
  currentValue: "medium",
  options: [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
  ],
};

/**
 * An adapter whose look's runs answer as given, by their first argument, keeping each call, and
 * apart from them the one that lists the person's plugins (`listed`), none unless given; the
 * session it opens for its own model names `OWN`, and offers `THINKING` with `thinks`.
 */
function looking(
  answers: {
    auth?: Answer;
    models?: Answer;
    prices?: Answer;
    plugins?: Answer;
    own?: "none" | "fails";
    version?: string | null;
    thinks?: true;
  } = {},
  programPath?: string,
  host: LaunchHost = { platform: "darwin", exists: () => false },
) {
  /** Every run, its version's too, by its first argument. */
  const runs: string[] = [];
  const calls: ProgramCall[] = [];
  const listed: ProgramCall[] = [];
  const programs: ScriptedAcp[] = [];
  /** The starts of those. */
  const launches: ProgramLaunch[] = [];
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "0.0.0-test",
    host,
    ...(programPath !== undefined && { programPath }),
    start: (launch) => {
      launches.push(launch);
      const config = [...CONFIG, ...(answers.thinks ? [THINKING] : [])].flatMap((option) =>
        option.id !== "model"
          ? [option]
          : answers.own === "none"
            ? []
            : [{ ...option, currentValue: OWN, options: [{ value: OWN, name: "Large" }] }],
      );
      const program = new ScriptedAcp().on("session/new", (call) =>
        answers.own === "fails"
          ? call.fail(-32603, "could not start")
          : call.answer({ sessionId: "ses_look", configOptions: config }),
      );
      programs.push(program);
      return program.process;
    },
    startProgram: (call) => {
      runs.push(call.args[0]!);
      const version = versionRun(call, answers.version);
      if (version !== undefined) return version;
      const lists = call.args[0] === "debug";
      (lists ? listed : calls).push(call);
      const result = lists
        ? (answers.plugins ?? { code: 0, stdout: info() })
        : call.args[0] === "auth"
          ? (answers.auth ?? { code: 0, stdout: SIGNED_IN })
          : call.args.includes("--verbose")
            ? (answers.prices ?? { code: 0, stdout: PRICED })
            : (answers.models ?? { code: 0, stdout: LISTED });
      if (result === "throws") throw new Error("PATH=/secret could not start");
      return {
        ended: result === "never" ? new Promise(() => {}) : Promise.resolve(result),
        stop() {},
      };
    },
  });
  return { adapter, calls, launches, listed, programs, runs };
}

const lookOf = (more: Partial<LookInput> = {}): LookInput => ({
  env: { PATH: withProgram() },
  cwd: "/",
  signal: new AbortController().signal,
  ...more,
});

const model = (id: string, isDefault = false) => ({
  id,
  name: id,
  isDefault,
  efforts: [],
  fast: false,
});

describe("a look at OpenCode", () => {
  it("is not found when no program is on the PATH, and runs nothing", async () => {
    const { adapter, calls, programs } = looking();
    const look = await adapter.look(lookOf({ env: { PATH: tempDir("empty-path-") } }));
    expect(look).toEqual({ found: false });
    expect(calls).toEqual([]);
    expect(programs).toEqual([]);
  });

  it("reads its sign-in, its models and its own default, and closes the session it opened", async () => {
    const folder = withProgram();
    const { adapter, calls, programs } = looking();
    const given = { PATH: folder, KEPT: "yes" };
    const cwd = tempDir("engine-cwd-");
    const look = await adapter.look(lookOf({ env: given, cwd }));
    const env = { ...given, npm_config_audit: "false", OPENCODE_DISABLE_SHARE: "1" };
    const short = {
      ...env,
      npm_config_offline: "true",
      XDG_STATE_HOME: join(cwd, "opencode-state"),
    };
    expect(look).toEqual({
      found: true,
      signedIn: true,
      models: [
        { ...model("opencode/big-pickle"), free: true },
        model("bravo/large", true),
        model("bravo/small"),
      ],
    });
    const program = join(folder, "opencode");
    expect(calls).toEqual([
      { command: program, args: ["auth", "list"], cwd, env, stdin: "" },
      { command: program, args: ["models"], cwd, env: short, stdin: "" },
      {
        ...{ command: program, args: ["models", "opencode", "--verbose"], cwd, stdin: "" },
        env: short,
        keepChars: 2_000_000,
      },
      // The session it opened for that is removed, so the person's list doesn't keep it.
      { command: program, args: ["session", "delete", "ses_look"], cwd, env: short, stdin: "" },
    ]);
    // The session told no instructions, given no tool and no prompt, and closed.
    expect(programs).toHaveLength(1);
    expect(programs[0]!.sentOf("session/new")[0]).toMatchObject({
      params: { cwd, mcpServers: [] },
    });
    expect(programs[0]!.sentOf("session/prompt")).toEqual([]);
    expect(programs[0]!.stops).toBe(1);
  });

  it("#5810: its short runs install nothing, whatever the person's npm says, and a bot's session is started as they set it", async () => {
    const cwd = tempDir("engine-cwd-");
    const theirs = {
      ...{ PATH: withProgram(), NPM_CONFIG_OFFLINE: "false", npm_config_cache: "/their/cache" },
      XDG_STATE_HOME: "/their/state",
    };
    const { adapter, calls, launches, listed } = looking();
    const set = ({
      env,
      args,
    }: {
      env: Readonly<Record<string, string>>;
      args: readonly string[];
    }) => [
      args[0],
      Object.entries(env)
        .filter(([name]) => /offline|cache|state/iu.test(name))
        .toSorted(([a], [b]) => (a < b ? -1 : 1)),
    ];
    const offline = ["npm_config_offline", "true"];
    const cache = ["npm_config_cache", "/their/cache"];
    const asTheySet = [["NPM_CONFIG_OFFLINE", "false"], ["XDG_STATE_HOME", "/their/state"], cache];
    const short = [["XDG_STATE_HOME", join(cwd, "opencode-state")], cache, offline];
    const look = await adapter.look(lookOf({ env: theirs, cwd }));
    expect(look).toMatchObject({ found: true, models: [{}, { id: OWN, isDefault: true }, {}] });
    expect(listed.map(({ args }) => args)).toEqual([["debug", "info"]]);
    expect(listed.map(set)).toEqual([["debug", short]]);
    expect(calls.map(set)).toEqual([
      ["auth", asTheySet],
      ["models", short],
      ["models", short],
      ["session", short],
    ]);
    // Its own model can come from the person's state folder.
    expect(launches.map(set)).toEqual([
      ["acp", [["XDG_STATE_HOME", "/their/state"], cache, offline]],
    ]);
    for (const permissionMode of ["ask", "full-access", undefined] as const) {
      const bots = looking();
      await bots.adapter.openSession({
        ...{ cwd, instructions: "", env: theirs, model: OWN },
        ...(permissionMode && { permissionMode }),
      });
      expect(bots.launches.map(set)).toEqual([["acp", asTheySet]]);
    }
  });

  it("#5810: with a plugin of the person's, or no answer to that, its runs are as they set it", async () => {
    const theirs = { PATH: withProgram(), XDG_STATE_HOME: "/their/state" };
    for (const plugins of [
      { code: 0, stdout: info("my-provider") },
      { code: 0, stdout: info("file:///their/plugin/none", "none") },
      { code: 0, stdout: "" },
      { code: 1, stdout: info() },
      "throws",
    ] as const) {
      const { adapter, calls, launches } = looking({ plugins });
      expect(await adapter.look(lookOf({ env: theirs }))).toMatchObject({
        models: [{}, { id: OWN, isDefault: true }, {}],
      });
      expect(calls.map(({ args }) => args[0])).toEqual(["auth", "models", "models", "session"]);
      expect(launches).toHaveLength(1);
      for (const { env } of [...calls, ...launches]) {
        expect(env).toMatchObject(theirs);
        expect(env).not.toHaveProperty("npm_config_offline");
      }
    }
  });

  it("reads no models, and opens no session, when the engine keeps the list it has", async () => {
    const { adapter, calls, programs } = looking({
      auth: { code: 0, stdout: SIGNED_OUT },
      models: { code: 0, stdout: "" },
    });
    const asked: unknown[] = [];
    const look = await adapter.look(lookOf({ readModels: (seen) => (asked.push(seen), false) }));
    expect(look).toEqual({ found: true, signedIn: false });
    expect(asked).toEqual([{ signedIn: false }]);
    // Signed out, and no model it could run: it is listed once, to tell.
    expect(calls.map((call) => call.args)).toEqual([["auth", "list"], ["models"]]);
    expect(programs).toEqual([]);
  });

  it("with no sign-in listed but models it can run, says nothing of its sign-in: it is usable", async () => {
    const { adapter, calls } = looking({ auth: { code: 0, stdout: SIGNED_OUT } });
    const look = await adapter.look(lookOf({ readModels: () => false }));
    expect(look).toEqual({ found: true });
    expect(calls.map((call) => call.args)).toEqual([["auth", "list"], ["models"]]);
    const read = await looking({ auth: { code: 0, stdout: SIGNED_OUT } }).adapter.look(lookOf());
    expect(read).toMatchObject({ found: true, models: expect.any(Array) });
    expect("signedIn" in read).toBe(false);
  });

  it("#5467: with no sign-in listed, says so when all it can run are its own free models", async () => {
    const auth = { code: 0, stdout: SIGNED_OUT };
    const own = { code: 0, stdout: "opencode/big-pickle\nopencode/iceman-free\n" };
    const look = async (more: Parameters<typeof looking>[0], input: Partial<LookInput> = {}) =>
      "onlyFree" in (await looking({ auth, models: own, ...more }).adapter.look(lookOf(input)));
    expect(await look({})).toBe(true);
    // Also at a look that keeps the list there is.
    expect(await look({}, { readModels: () => false })).toBe(true);
    // One of another provider's among them, or a sign-in: not only those.
    expect(await look({ models: { code: 0, stdout: LISTED } })).toBe(false);
    expect(await look({ auth: { code: 0, stdout: SIGNED_IN } })).toBe(false);
    expect(await look({ auth: { code: 0, stdout: "Unknown command\n" } })).toBe(false);
  });

  it.each([
    ["1.0.215\n", "runs"],
    ["1.0.216\n", "asks"],
    ["1.15.13\n", "asks"],
    ["1.16.0\n", undefined],
    ["local\n", "asks"],
    ["", "asks"],
  ])("#5467: says what a newer version than %j is needed for", async (version, needs) => {
    for (const readModels of [() => true, () => false]) {
      const look = await looking({ version }).adapter.look(lookOf({ readModels }));
      expect(look).toMatchObject({ found: true, signedIn: true });
      expect("needs" in look ? look.needs : undefined).toBe(needs);
    }
  });

  it("#5467: one that reads its models asks for its version once, for the session it opens anyway", async () => {
    const { adapter, runs } = looking();
    await adapter.look(lookOf());
    expect(runs.filter((each) => each === "--version")).toHaveLength(1);
  });

  it("#5467: asks for a version once, first, until the program's file changes", async () => {
    const answers = { version: "1.19.6\n" };
    const { adapter, runs } = looking(answers);
    const input = lookOf({ readModels: () => false });
    await adapter.look(input);
    expect(runs.splice(0)).toEqual(["--version", "auth"]);
    await adapter.look(input);
    expect(runs.splice(0)).toEqual(["auth"]);
    appendFileSync(join(input.env.PATH!, "opencode"), "# another\n");
    answers.version = "1.4.11\n";
    const old = { needs: "asks", tooOld: "1.4.11\n" };
    expect(await adapter.look(input)).toEqual({ found: true, signedIn: true, ...old });
    expect(runs.splice(0)).toEqual(["--version", "auth"]);
    // Another program found, as a change of the PATH brings one.
    await adapter.look(lookOf({ readModels: () => false }));
    expect(runs).toEqual(["--version", "auth"]);
  });

  it("#5467: goes by the version a bot's start read", async () => {
    const PATH = withProgram();
    const { adapter, runs } = looking({}, join(PATH, "opencode"));
    const input = lookOf({ env: { PATH }, readModels: () => false });
    const session = await adapter.openSession({
      ...{ cwd: input.cwd, instructions: "", env: input.env, model: "bravo/large" },
    });
    await session.close();
    runs.splice(0);
    expect(await adapter.look(input)).toEqual({ found: true, signedIn: true });
    expect(runs).toEqual(["auth"]);
  });

  it("#5467: asks one too old again at each look, so an update that leaves the file counts", async () => {
    const answers = { version: "1.0.215\n" };
    const { adapter } = looking(answers);
    const input = lookOf({ readModels: () => false });
    expect(await adapter.look(input)).toMatchObject({ needs: "runs" });
    answers.version = "1.19.6\n";
    expect(await adapter.look(input)).toEqual({ found: true, signedIn: true });
  });

  it("#8992: on Windows, one too old says which file it is, for the engine to tell how it came", async () => {
    const program = "C:\\made-up\\opencode.exe";
    const answers = { version: "1.0.215\n" };
    const { adapter } = looking(answers, program, { platform: "win32", exists: () => true });
    const input = lookOf({ readModels: () => false });
    expect(await adapter.look(input)).toMatchObject({ needs: "runs", program });
    answers.version = "1.19.6\n";
    expect(await adapter.look(input)).not.toHaveProperty("program");
  });

  it("#5467: a version that doesn't come in time costs nothing else, nor another read of the models", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const answers: { version: string | null } = { version: null };
    const { adapter } = looking(answers);
    const seen: unknown[] = [];
    const input = lookOf({ readModels: (each) => (seen.push(each), false) });
    const cutOff = async () => {
      let look: unknown;
      void adapter.look(input).then((answer) => (look = answer));
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
      await vi.advanceTimersByTimeAsync(LOOK_VERSION_DEADLINE_MS);
      await vi.waitFor(() => expect(look).toBeDefined());
      return look;
    };
    expect(await cutOff()).toEqual({ found: true, signedIn: true, needs: "version" });
    answers.version = "1.4.11\n";
    expect(await adapter.look(input)).toMatchObject({ needs: "asks" });
    // What was known of the same file stands.
    answers.version = null;
    const old = { needs: "asks", tooOld: "1.4.11\n" };
    expect(await cutOff()).toEqual({ found: true, signedIn: true, ...old });
    expect(seen).toEqual([{ signedIn: true }, { signedIn: true }, { signedIn: true }]);
  });

  it.each(["opencode v2.5.1\n", "\u001b[1mopencode\u001b[0m v2.5.1\n", "2.0.0-beta.1\n"])(
    "#5467: on %j, not tried yet, it starts nothing else of the program, and no bot runs on it",
    async (version) => {
      const readModels = vi.fn(() => true);
      const { adapter, runs, programs } = looking({ version });
      expect(await adapter.look(lookOf({ readModels }))).toEqual({
        ...{ found: true, untried: 2 },
      });
      expect(runs).toEqual(["--version"]);
      expect(programs).toEqual([]);
      expect(readModels).not.toHaveBeenCalled();
    },
  );

  it("says nothing of its sign-in when that list can't be read, and still lists its models", async () => {
    for (const auth of [
      { code: 1, stdout: SIGNED_IN },
      { code: 0, stdout: "Unknown command\n" },
    ]) {
      const look = await looking({ auth }).adapter.look(lookOf());
      expect(look).toMatchObject({ found: true });
      expect("signedIn" in look, JSON.stringify(auth)).toBe(false);
    }
  });

  it("has no default when its session names none, or can't be opened", async () => {
    for (const own of ["none", "fails"] as const) {
      const look = await looking({ own }).adapter.look(lookOf());
      expect(look).toMatchObject({ found: true, signedIn: true });
      expect("models" in look && look.models?.map((each) => each.isDefault), own).toEqual([
        false,
        false,
        false,
      ]);
    }
  });

  it("#6989: gives its own default the levels of the thinking level its session offers, the one in force as that model's own", async () => {
    const { adapter, programs } = looking({ thinks: true });
    expect(await adapter.look(lookOf())).toEqual({
      found: true,
      signedIn: true,
      models: [
        { ...model("opencode/big-pickle"), free: true },
        { ...model(OWN, true), efforts: ["low", "medium", "high"], defaultEffort: "medium" },
        // A change of model can change them: another model's aren't known.
        model("bravo/small"),
      ],
    });
    // Read, never set.
    expect(programs[0]!.sentOf("session/set_config_option")).toEqual([]);
  });

  it("#6989: gives no model levels, as before, when its session offers no thinking level, names no model or can't be opened", async () => {
    for (const answers of [
      {},
      { thinks: true, own: "none" },
      { thinks: true, own: "fails" },
    ] as const) {
      const look = await looking(answers).adapter.look(lookOf());
      const levels = "models" in look ? look.models?.map((each) => each.efforts) : undefined;
      expect(levels, JSON.stringify(answers)).toEqual([[], [], []]);
    }
  });

  it("could not look when its models can't be listed, it is stopped or never starts", async () => {
    for (const models of [
      { code: 1, stdout: LISTED },
      { code: 0, stdout: "Error: something went wrong\n" },
    ] as const) {
      expect(await looking({ models }).adapter.look(lookOf())).toEqual(COULD_NOT_LOOK);
    }
    expect(await looking({ auth: "throws" }).adapter.look(lookOf())).toEqual(COULD_NOT_LOOK);
    const stop = new AbortController();
    const pending = looking({ auth: "never" }).adapter.look(lookOf({ signal: stop.signal }));
    stop.abort();
    expect(await pending).toEqual(COULD_NOT_LOOK);
    const stopped = new AbortController();
    stopped.abort();
    const { adapter, calls } = looking();
    expect(await adapter.look(lookOf({ signal: stopped.signal }))).toEqual(COULD_NOT_LOOK);
    expect(calls).toEqual([]);
  });

  it("never looks at a folder of its own: OpenCode has no setting for one", async () => {
    const { adapter, calls } = looking();
    expect(await adapter.look(lookOf({ home: tempDir("home-") }))).toEqual(COULD_NOT_LOOK);
    expect(calls).toEqual([]);
  });

  it("starts no sign-in of its own, takes the two modes it holds, and keeps its model a session", () => {
    const { adapter } = looking();
    expect(adapter.signInLaunch).toBeUndefined();
    expect(adapter.deviceSignIn).toBeUndefined();
    expect(adapter.capabilities()).toMatchObject({
      permissionModes: ["ask", "full-access"],
      modelPerSession: true,
      hasSpeedOption: false,
    });
  });
});

describe("`opencode auth list`, read", () => {
  it("is signed in with a credential it keeps or one its environment gives, and not with none", () => {
    expect(openCodeSignedIn(SIGNED_IN)).toBe(true);
    expect(openCodeSignedIn(BY_ENVIRONMENT)).toBe(true);
    expect(openCodeSignedIn(SIGNED_OUT)).toBe(false);
  });

  it("#3024: reads the mark a Windows console gives each of them", () => {
    const none = "T  Credentials \u001b[90mD:\\somewhere\\auth.json\n|\n—  0 credentials\n\n";
    const kept = none.replace("—  0", "\u001b[34m•\u001b[39m  Bravo api\n|\n—  1");
    const byEnvironment = `${none}T  Environment\n|\n•  Bravo BRAVO_KEY\n|\n—  1 environment variable\n`;
    expect([none, kept, byEnvironment].map(openCodeSignedIn)).toEqual([false, true, true]);
    expect(openCodeSignedIn("•  Bravo api\n")).toBeUndefined();
  });

  it("reads nothing from output that isn't that list", () => {
    for (const stdout of ["", "Unknown command: auth\n", "●  Anthropic api\n"])
      expect(openCodeSignedIn(stdout), stdout).toBeUndefined();
  });
});

describe("OpenCode's list of models, read", () => {
  it("keeps each model the binding can hold it to, once, in its order", () => {
    const read = openCodeModels("a/one\r\n\n  b/two/three  \na/one\nc/{env:X}\n");
    expect(read?.map((model) => model.id)).toEqual(["a/one", "b/two/three"]);
    expect(openCodeModels("")).toEqual([]);
  });

  it("reads nothing from output that is not a list of models", () => {
    for (const stdout of ["a/one\nNot a model\n", "no-provider\n", "/model\n", "a/one two\n"])
      expect(openCodeModels(stdout), stdout).toBeUndefined();
  });
});

describe("OpenCode's free models", () => {
  it("#5402: are looked up only when it lists models of its own, and a run that fails says nothing", async () => {
    const other = looking({ models: { code: 0, stdout: "bravo/large\n" } });
    expect(await other.adapter.look(lookOf())).toMatchObject({
      models: [model("bravo/large", true)],
    });
    expect(other.calls.map((call) => call.args[1])).not.toContain("opencode");
    for (const prices of [{ code: 1, stdout: PRICED }, "throws"] as const) {
      const look = await looking({ prices }).adapter.look(lookOf());
      expect(look).toMatchObject({ found: true, signedIn: true });
      const models = "models" in look ? (look.models ?? []) : [];
      expect(models).toHaveLength(3);
      expect(models.some((each) => "free" in each)).toBe(false);
    }
  });

  it("#5402: one the newer list doesn't name any more isn't offered", async () => {
    const models = { code: 0, stdout: `opencode/gone-free\n${LISTED}` };
    const current = [
      { ...model("opencode/big-pickle"), free: true },
      model("bravo/large", true),
      model("bravo/small"),
    ];
    expect(await looking({ models }).adapter.look(lookOf())).toEqual({
      ...{ found: true, signedIn: true, models: current },
    });
    // Its price can't be read: still there, with nothing said of it.
    const prices = { code: 0, stdout: PRICED + told("opencode/gone-free", undefined) };
    expect(await looking({ models, prices }).adapter.look(lookOf())).toEqual({
      ...{ found: true, signedIn: true },
      models: [model("opencode/gone-free"), ...current],
    });
    // A list that names none, or is cut short, takes none away.
    for (const stdout of ["", `${PRICED}opencode/gone-free\n{\n`]) {
      const look = await looking({ models, prices: { code: 0, stdout } }).adapter.look(lookOf());
      expect("models" in look && look.models?.map((each) => each.id)).toEqual([
        "opencode/gone-free",
        ...current.map((each) => each.id),
      ]);
    }
  });

  it("#5402: a price list that was cut takes no model away and says nothing of any, however whole it looks", async () => {
    const models = { code: 0, stdout: `opencode/zeta\n${LISTED}` };
    const prices = { code: 0, stdout: PRICED, stdoutCut: true } as const;
    const { adapter, calls } = looking({ models, prices });
    expect(await adapter.look(lookOf())).toMatchObject({
      models: [
        model("opencode/zeta"),
        model("opencode/big-pickle"),
        model("bravo/large", true),
        model("bravo/small"),
      ],
    });
    // It has room for far more than a name's answer: a hundred models are about 90,000 characters.
    const asked = calls.find((call) => call.args.includes("--verbose"));
    expect(asked?.keepChars).toBeGreaterThanOrEqual(1_000_000);
  });

  it("#5402: a run keeps as much of a long answer as it is asked to, and says when it was more", async () => {
    const run = (keepChars?: number) =>
      spawnProgram({
        command: process.execPath,
        args: ["-e", "process.stdout.write('x'.repeat(300_000))"],
        ...{ cwd: "/", env: {}, stdin: "" },
        ...(keepChars === undefined ? {} : { keepChars }),
      }).ended;
    const whole = await run(1_000_000);
    expect(whole.stdout).toHaveLength(300_000);
    expect(whole.stdoutCut).toBeUndefined();
    expect((await run()).stdoutCut).toBe(true);
  });

  it("#5402: are the ones of its own whose input and output cost nothing", () => {
    const read = openCodeFree(
      [
        told("opencode/free", NOTHING),
        told("opencode/paid", { ...NOTHING, input: 0.5, output: 2 }),
        told("opencode/paid-answers", { ...NOTHING, output: 2 }),
        told("opencode/unsaid", undefined),
        told("local/free", NOTHING),
        "opencode/broken\n{\n  not json\n}\n",
        told("opencode/last", NOTHING).replaceAll("\n", "\r\n"),
      ].join(""),
    );
    expect([...read]).toEqual([
      ["opencode/free", true],
      ["opencode/paid", false],
      ["opencode/paid-answers", false],
      ["opencode/unsaid", undefined],
      ["opencode/broken", undefined],
      ["opencode/last", true],
    ]);
    for (const stdout of ["", LISTED, "opencode/cut\n{\n"])
      expect(openCodeFree(stdout).size).toBe(0);
  });

  it("#5402: each have a line from OpenCode's terms, and one the terms don't name isn't left without", () => {
    const line = (id: string, free?: boolean) =>
      freeModelLine({ id: `opencode/${id}`, ...(free === undefined ? {} : { free }) });
    expect(line("big-pickle", true)).toBe("Free. Its maker may use your chats.");
    expect(line("nemotron-3.5-super-vl-free", true)).toBe(
      "Free. Its maker may use your chats. Don't send anything private.",
    );
    expect(line("deepseek-v4.1-flash-free", true)).toBe("Free");
    expect(line("new-one", true)).toBe("Free. Its maker may use your chats.");
    // OpenCode didn't say: a model the terms name, and one named free.
    expect(line("big-pickle")).toBe("Free. Its maker may use your chats.");
    expect(line("new-one-free")).toBe("Free. Its maker may use your chats.");
    expect(line("new-one")).toBe(
      "OpenCode didn't say what it costs. Its maker may use your chats.",
    );
    expect(line("new-one", false)).toBeUndefined();
    expect(freeModelLine({ id: "local/new-one-free" })).toBeUndefined();
    // No longer free.
    expect(line("big-pickle", false)).toBeUndefined();
    expect(line("new-one-free", false)).toBeUndefined();
  });

  it("#5402: OpenCode's own pick says its maker may use chats whichever free one it is, and asks for nothing private where the terms do", () => {
    const pick = (id: string, free?: boolean) =>
      freePickLine({ id, ...(free === undefined ? {} : { free }) });
    const line = "Free. The model's maker may use your chats.";
    expect(pick("opencode/deepseek-v4.1-flash-free")).toBe(line);
    expect(pick("opencode/big-pickle", true)).toBe(line);
    expect(pick("opencode/nemotron-3.5-super-vl-free")).toBe(
      `${line} Don't send anything private.`,
    );
    expect(pick("opencode/big-pickle", false)).toBeUndefined();
    expect(pick("opencode/new-one")).toBe(
      "OpenCode didn't say what it costs. The model's maker may use your chats.",
    );
    expect(pick("bravo/large")).toBeUndefined();
  });

  it("#5402: a price run that never ends is ended after five seconds, and the list stands without it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { adapter, calls } = looking({ prices: "never" });
      let look: unknown;
      void adapter.look(lookOf()).then((answer) => (look = answer));
      // Not `vi.waitFor`: it moves the stopped clock on by itself.
      while (!calls.at(-1)?.args.includes("--verbose")) await new Promise(setImmediate);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(look).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() =>
        expect(look).toEqual({
          found: true,
          signedIn: true,
          models: [model("opencode/big-pickle"), model("bravo/large", true), model("bravo/small")],
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("OpenCode's starts, one at a time", () => {
  it("starts a session, a look's run and the next session each once the one before is done", async () => {
    const folder = withProgram();
    const programs: ScriptedAcp[] = [];
    const runs: ProgramCall[] = [];
    let endRun: (result: ProgramResult) => void = () => {};
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "0.0.0-test",
      host: { platform: "darwin", exists: () => false },
      start: () => {
        const program = new ScriptedAcp().on("initialize", undefined);
        programs.push(program);
        return program.process;
      },
      startProgram: (call) => {
        const version = versionRun(call);
        if (version !== undefined) return version;
        runs.push(call);
        return { ended: new Promise((resolve) => (endRun = resolve)), stop() {} };
      },
    });
    const input = { cwd: "/", instructions: "", env: { PATH: folder }, model: "local/small" };
    const signal = new AbortController().signal;

    const first = adapter.openSession(input);
    await vi.waitFor(() => expect(programs).toHaveLength(1));
    // Its sign-in alone: the engine keeps the models it has.
    const look = adapter.look({ env: { PATH: folder }, cwd: "/", signal, readModels: () => false });
    const second = adapter.openSession(input);
    // The look has found the program and waits its turn.
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Nothing else starts while the first opens.
    expect(runs).toEqual([]);
    expect(programs).toHaveLength(1);

    const answer = async (program: ScriptedAcp) =>
      (await program.next("initialize")).answer({
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: "Scripted", version: "1.19.6" },
        authMethods: [],
      });
    // Each in the order it asked: the second session, then the look.
    await answer(programs[0]!);
    await first;
    await vi.waitFor(() => expect(programs).toHaveLength(2));
    expect(runs).toEqual([]);
    await answer(programs[1]!);
    await second;
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    endRun({ code: 0, stdout: SIGNED_IN });
    expect(await look).toEqual({ found: true, signedIn: true });
  });

  it("a look stopped while it waits its turn starts nothing", async () => {
    const folder = withProgram();
    const runs: ProgramCall[] = [];
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "0.0.0-test",
      host: { platform: "darwin", exists: () => false },
      start: () => new ScriptedAcp().on("initialize", undefined).process,
      startProgram: (call) => {
        const version = versionRun(call);
        if (version !== undefined) return version;
        runs.push(call);
        return { ended: Promise.resolve({ code: 0, stdout: "" }), stop() {} };
      },
    });
    void adapter
      .openSession({ cwd: "/", instructions: "", env: { PATH: folder }, model: "local/small" })
      .catch(() => {});
    await flush();
    const stop = new AbortController();
    const look = adapter.look({ env: { PATH: folder }, cwd: "/", signal: stop.signal });
    stop.abort();
    expect(await look).toEqual(COULD_NOT_LOOK);
    expect(runs).toEqual([]);
  });
});
