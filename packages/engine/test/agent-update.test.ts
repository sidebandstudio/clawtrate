// The update of an agent that is too old for a bot, OpenCode most of all: which copies the engine
// can update, the one command each starts, how it waits for bots at work, and what says that it
// worked. No program is ever started: the installer's start and npm's answers are stand-ins, the
// look's answers are the test's, and every program is a file in a temporary folder that nothing
// runs.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ASKS_FIRST_FROM,
  CODEX_ASKS_FROM,
  type AgentAdapter,
  type AgentLook,
  type ProgramCall,
  type ProgramLaunch,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  INSTALL_LOCKS,
  INSTALLERS,
  installLockFile,
  installPath,
  LOCK_BUSY,
  startRecord,
} from "../src/agents/install.ts";
import { installLine, OPENCODE_LINES, OPENCODE_VERSION } from "../src/agents/installers.ts";
import {
  createAgentWork,
  INSTALL_LIMIT_MS,
  NPM_ASK_MS,
  START_AGAIN_MS,
  type SetUpChild,
  type SetUpEnd,
} from "../src/agents/setup.ts";
import { subscriptionDeciders } from "../src/index.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const until = (check: () => void) => vi.waitFor(check, { timeout: 5_000, interval: 5 });
const SCRIPT = new TextEncoder().encode("#!/bin/sh\nexit 0\n");

const usable = { found: true, signedIn: true } as const;
const old = (tooOld = "1.14.33\n", needs: "runs" | "asks" = "asks"): AgentLook => ({
  ...usable,
  needs,
  tooOld,
});
/** A look at a program that didn't say its version in time. */
const unheard: AgentLook = { ...usable, needs: "version" };

/** A file of npm's settings, with `line`. */
function npmrc(folder: string, line: string, name = ".npmrc"): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), `${line}\n`);
}

/** A program's file, which nothing runs. */
function program(path: string, text = "#!/bin/sh\nexit 3\n"): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
}
function link(to: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(to, path);
}

/** A node and an npm in `prefix`, as Node's own package has them. */
function node(prefix: string): void {
  program(join(prefix, "bin/node"));
  program(join(prefix, "lib/node_modules/npm/bin/npm-cli.js"));
  link("../lib/node_modules/npm/bin/npm-cli.js", join(prefix, "bin/npm"));
}
/** OpenCode, or `named` as `called`, as npm puts it in `prefix`. */
function byNpm(prefix: string, named = "opencode-ai", called = "opencode"): string {
  const file = program(join(prefix, `lib/node_modules/${named}/bin/${called}`));
  link(`../lib/node_modules/${named}/bin/${called}`, join(prefix, `bin/${called}`));
  return file;
}

/**
 * What an npm answers when it is asked for its settings, from the places it reads: the file in the
 * folder it is told or in its own, the person's, then the variables. `knows` how much it is asked:
 * npm 12 all of it, npm 10 not the last two, npm 6 only the first name.
 */
function npmSays({ command, args, env }: ProgramCall, knows: "all" | "one" | "first"): string {
  const at = args.indexOf("--prefix");
  const folder = at < 0 ? dirname(dirname(command)) : args[at + 1]!;
  const lines = [join(folder, "etc/npmrc"), join(env.HOME!, ".npmrc")]
    .filter((file) => existsSync(file))
    .flatMap((file) => readFileSync(file, "utf8").split("\n"));
  const said = new Map([
    ["ignore-scripts", "false"],
    ["allow-scripts", knows === "all" ? "" : "undefined"],
    ["strict-allow-scripts", knows === "all" ? "false" : "undefined"],
    ...lines.filter(Boolean).map((line) => line.split("=") as [string, string]),
    ...Object.entries(env)
      .filter(([name]) => /^npm_config_/i.test(name))
      .map(([name, value]) => [name.slice(11).toLowerCase().replaceAll("_", "-"), value] as const),
  ]);
  const names = args.slice(2, args.indexOf("-g"));
  if (knows === "first") return `${said.get(names[0]!)}\n`;
  return `${names.map((name) => `${name}=${said.get(name)}`).join("\n")}\n`;
}

function computer(
  platform: "darwin" | "linux" = "darwin",
  agent: "opencode" | "claude" | "codex" = "opencode",
) {
  const home = realpathSync(tempDir("person-"));
  const cwd = tempDir("engine-home-");
  const path = recordPath();
  const record = testRecord(path, { deciders: subscriptionDeciders({ engineHome: cwd }) });
  /** The one bot, on `kind`, working on the computer `on`, or here. */
  const botOn = (kind: string, on: string | null = null) => {
    const db = new DatabaseSync(path);
    db.prepare(
      `UPDATE bots SET agent = ?1, subscription = ?1, works_on = ?2, model = 'some/model',
         model_subscription = ?1`,
    ).run(kind, on);
    db.close();
  };
  botOn(agent);
  let sent = 0;
  /** Sends the bot a message in a new task: what its run is asked, and its end. */
  const bot = () => {
    sent += 1;
    const taskId = taskIdOf(createTask(record, `create-${sent}`));
    const sentAs = sendMessage(record, taskId, `send-${sent}`);
    expect(sentAs.receipt.error).toBeNull();
    const turnId = record.snapshot(taskId).turns[0]!.id;
    const step = (kind: string, more: object = {}) => {
      const { receipt } = record.commit({
        ...{ id: `${kind}-${turnId}`, kind, at: 3_000 },
        payload: { turnId, ...more },
      });
      expect(receipt.status).toBe("accepted");
    };
    return {
      begins: (subscriptionId?: string) =>
        step("turn.begin", subscriptionId === undefined ? {} : { subscriptionId }),
      asks: () =>
        step("turn.request", {
          ...{ requestId: `request-${turnId}`, status: "open", prompt: "Which one?" },
          ...{ options: [], kind: "question" },
        }),
      ends: () => step("turn.end", { status: "finished" }),
    };
  };
  /** npm as it is asked for its settings: how it answers, and each ask. */
  const npm = {
    knows: "all" as "all" | "one" | "first",
    code: 0 as number | null,
    hangs: false,
    asked: [] as ProgramCall[],
    stopped: 0,
  };
  const clock = manualClock();
  const launches: ProgramLaunch[] = [];
  const children: { exit(code: number | null): void }[] = [];
  const fetched: string[] = [];
  const looks = { now: old(), next: [] as AgentLook[], made: 0 };
  /** Runs as the installer is fetched, before it is started. */
  const meanwhile = { do: (): void => {} };
  const PATH = [join(home, "bin"), join(home, ".opencode/bin")];
  const env: Record<string, string> = { PATH: PATH.join(":") };
  /** What the maker of Codex answers when it is asked for the newest version. */
  const newest = { says: '{"tag_name":"rust-v0.180.0"}' };
  const adapter: AgentAdapter = {
    kind: agent,
    capabilities: () => ({
      canSteer: false,
      canResumeAfterRestart: true,
      permissionModes: [],
      hasSpeedOption: false,
    }),
    openSession: () => Promise.reject(new Error("no session here")),
    look: async ({ readModels }) => {
      looks.made += 1;
      const look = looks.next.shift() ?? looks.now;
      // Claude Code's says its version there, and not in its answer.
      if (agent === "claude") readModels?.({ version: "2.1.330", signedIn: true });
      return look;
    },
  };
  const start = (launch: ProgramLaunch): SetUpChild => {
    // Linux's try of the lock: free.
    if (launch.args.slice(-2).join(" ") === "-c exit 0")
      return {
        exited: Promise.resolve({ code: 0, signal: null, started: true }),
        end: async () => {},
      };
    launches.push(launch);
    const { promise: exited, resolve } = Promise.withResolvers<SetUpEnd>();
    children.push({ exit: (code) => resolve({ code, signal: null, started: true }) });
    return { exited, end: async () => {} };
  };
  const engine = () =>
    createAgentWork({
      ...{ record, env, cwd, clock },
      agents: new Map([[agent, adapter]]),
      setUp: {
        ...{ start, platform, home },
        run: (call) => {
          npm.asked.push(call);
          const { code } = npm;
          return {
            ended: npm.hangs
              ? new Promise(() => {})
              : Promise.resolve({ code, stdout: npmSays(call, npm.knows) }),
            stop: () => void (npm.stopped += 1),
          };
        },
        canRun: () => true,
        ownRuntime: () => false,
        fetch: async (url) => {
          fetched.push(url.href);
          meanwhile.do();
          return {
            ...{ status: 200, location: null, close() {} },
            body: (async function* () {
              yield url.pathname.endsWith("/channels/latest")
                ? new TextEncoder().encode(newest.says)
                : SCRIPT;
            })(),
          };
        },
      },
    });
  const work = engine();
  onTestFinished(() => work.close());
  const call = (kind: string) => work.callers[kind]!({ agent }, new AbortController().signal);
  const lockFile = installLockFile(INSTALL_LOCKS[platform]!, home, INSTALLERS[agent]!);
  return {
    ...{ home, env, work, clock, launches, children, fetched, looks, meanwhile, lockFile },
    ...{ record, bot, botOn, npm, engine, newest },
    update: () => call("agent.update"),
    install: () => call("agent.install"),
    row: () => work.list()[0]!,
    records: () => startRecord(dirname(lockFile), INSTALLERS[agent]!.starts).names(),
    attempts: () => {
      const root = join(cwd, "installs");
      return existsSync(root) ? readdirSync(root) : [];
    },
  };
}

type Here = ReturnType<typeof computer>;
/** OpenCode from npm in a folder of `here` with its own node and npm: that folder. */
function fromNpm(here: Here): string {
  const prefix = join(here.home, "node");
  node(prefix);
  byNpm(prefix);
  here.env.PATH = `${prefix}/bin`;
  return prefix;
}

const failed = (reason: string) => ({ value: { result: "failed", reason } });
const updated = { value: { result: "installed" } };

describe("the update of an old OpenCode", () => {
  it("#5658: a copy from its maker's script is updated by that script, in place, under the install's lock", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    await here.work.lookAll();
    expect(here.row()).toMatchObject({ programNeeds: "asks", canUpdate: true });
    expect(here.row().updateCommand).toBe(OPENCODE_LINES.posix);
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    expect(here.fetched).toEqual(["https://opencode.ai/install"]);
    const { command, args } = here.launches[0]!;
    expect([command, ...args.slice(0, 6)]).toEqual([
      ...["/usr/bin/lockf", "-k", "-s", "-t", "0", here.lockFile, "/bin/bash"],
    ]);
    expect(args.slice(7)).toEqual(["--version", OPENCODE_VERSION, "--no-modify-path"]);
    // An app from before `updating` goes by `installing`.
    expect(here.row()).toMatchObject({ updating: true, installing: true, programNeeds: "asks" });
    expect(here.records()).toHaveLength(1);
    here.looks.now = usable;
    here.children[0]!.exit(0);
    expect(await updating).toEqual(updated);
    for (const gone of ["programNeeds", "canUpdate", "updateCommand", "updating"])
      expect(here.row()).not.toHaveProperty(gone);
    expect(here.row().installing).toBe(false);
    expect(here.records()).toEqual([]);
    expect(here.attempts()).toEqual([]);
  });

  it("#5658: a copy from npm is updated by npm, told the folder the copy is in, with nothing fetched", async () => {
    const here = computer();
    const prefix = join(here.home, "node-20");
    node(prefix);
    byNpm(prefix);
    // Another Node comes first on the PATH, as with two of them.
    node(join(here.home, "node-22"));
    here.env.PATH = `${here.home}/node-22/bin:${prefix}/bin`;
    await here.work.lookAll();
    expect(here.row()).toMatchObject({ canUpdate: true });
    const named = `opencode-ai@${OPENCODE_VERSION}`;
    expect(here.row().updateCommand).toBe(`npm install -g --allow-scripts=${named} ${named}`);
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    expect(here.launches[0]).toEqual({
      command: "/usr/bin/lockf",
      args: [
        ...["-k", "-s", "-t", "0", here.lockFile, `${prefix}/bin/npm`],
        ...["install", "-g", "--prefix", prefix],
        // An npm that runs only scripts it is told of is told of this one package.
        ...[`--allow-scripts=${named}`, named],
      ],
      env: {
        ...{ HOME: here.home, LANG: "en_US.UTF-8" },
        PATH: `${prefix}/bin:${prefix}/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
        ...{ npm_config_audit: "false", npm_config_fund: "false" },
        npm_config_update_notifier: "false",
      },
      cwd: dirname(here.lockFile),
    });
    here.looks.now = usable;
    here.children[0]!.exit(0);
    expect(await updating).toEqual(updated);
    expect(here.fetched).toEqual([]);
  });

  it("#5658: a copy in a folder of the person's own is updated with the npm on the PATH", async () => {
    const here = computer();
    const prefix = join(here.home, ".npm-global");
    byNpm(prefix);
    node(join(here.home, "node-22"));
    here.env.PATH = `${prefix}/bin:${here.home}/node-22/bin`;
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    const { args } = here.launches[0]!;
    expect(args.slice(5, 9)).toEqual([`${here.home}/node-22/bin/npm`, "install", "-g", "--prefix"]);
    expect(args[9]).toBe(prefix);
    here.children[0]!.exit(1);
    expect(await updating).toEqual(failed("installer-failed"));
  });

  /** OpenCode as Homebrew puts it there from `tap`, its file at `inside` in its own folder. */
  const byHomebrew = (here: Here, tap: string | undefined, inside: string): string => {
    const keg = join(here.home, "homebrew/Cellar/opencode/1.14.33");
    link(program(join(keg, inside)), join(here.home, "homebrew/bin/opencode"));
    if (tap !== undefined)
      writeFileSync(join(keg, "INSTALL_RECEIPT.json"), JSON.stringify({ source: { tap } }));
    here.env.PATH = `${here.home}/homebrew/bin`;
    return keg;
  };
  const TAP = "brew upgrade anomalyco/tap/opencode";
  const script = OPENCODE_LINES.posix;
  const named = `opencode-ai@${OPENCODE_VERSION}`;
  it.each<[string, string | undefined, (here: Here) => void]>([
    [
      "of an earlier first number",
      script,
      (here) => {
        program(join(here.home, ".opencode/bin/opencode"));
        here.looks.now = old("0.15.8\n", "runs");
      },
    ],
    [
      "that doesn't say a version",
      script,
      (here) => {
        program(join(here.home, ".opencode/bin/opencode"));
        here.looks.now = old("local\n");
      },
    ],
    [
      "from npm, of an earlier first number",
      `npm install -g --allow-scripts=${named} ${named}`,
      (here) => {
        fromNpm(here);
        here.looks.now = old("0.15.8\n", "runs");
      },
    ],
    [
      "from pnpm",
      `pnpm remove -g opencode-ai && ${script}`,
      (here) => {
        program(join(here.home, "Library/pnpm/opencode"));
        here.env.PATH = `${here.home}/Library/pnpm`;
      },
    ],
    [
      "from bun",
      `bun remove -g opencode-ai && ${script}`,
      (here) => {
        const file = ".bun/install/global/node_modules/opencode-ai/bin/opencode";
        link(program(join(here.home, file)), join(here.home, ".bun/bin/opencode"));
        here.env.PATH = `${here.home}/.bun/bin`;
      },
    ],
    [
      "from its maker's Homebrew tap",
      TAP,
      (here) => byHomebrew(here, "anomalyco/tap", "bin/opencode"),
    ],
    [
      "from Homebrew's own formula, which has gone on to version 2",
      undefined,
      (here) => byHomebrew(here, "homebrew/core", "bin/opencode"),
    ],
    [
      "from Homebrew with npm's folders inside, npm there too",
      undefined,
      (here) => {
        const inside = "libexec/lib/node_modules/opencode-ai/bin/opencode";
        const keg = byHomebrew(here, "homebrew/core", inside);
        link("../lib/node_modules/opencode-ai/bin/opencode", join(keg, "libexec/bin/opencode"));
        node(join(here.home, "node"));
        here.env.PATH += `:${here.home}/node/bin`;
      },
    ],
  ])("#5658: a copy %s is the person's to update: nothing is started", async (copy, line, put) => {
    const here = computer();
    put(here);
    await here.work.lookAll();
    expect(here.row()).toHaveProperty("programNeeds");
    expect(here.row()).not.toHaveProperty("canUpdate");
    expect(here.row().updateCommand).toBe(line);
    // Homebrew takes no version: the whole name of the maker's own formula keeps to its first number.
    if (line !== undefined && line !== TAP) expect(line).toContain(OPENCODE_VERSION);
    expect(here.row().homebrewAhead).toBe(/^from Homebrew/.test(copy) ? true : undefined);
    expect(here.row()).not.toHaveProperty("updateTo");
    expect(await here.update()).toEqual(failed("not-supported"));
    expect(here.launches).toEqual([]);
    expect(here.fetched).toEqual([]);
  });

  it.each<[string, (here: Here) => void]>([
    [
      "whose Homebrew receipt can't be read",
      (here) => {
        const keg = byHomebrew(here, undefined, "bin/opencode");
        writeFileSync(join(keg, "INSTALL_RECEIPT.json"), "{");
      },
    ],
    ["from another Homebrew tap", (here) => void byHomebrew(here, "someone/tap", "bin/opencode")],
    [
      "npm built inside Homebrew's folder",
      (here) => {
        const inside = "libexec/lib/node_modules/opencode-ai/bin/opencode";
        const keg = byHomebrew(here, undefined, inside);
        link("../lib/node_modules/opencode-ai/bin/opencode", join(keg, "libexec/bin/opencode"));
        node(join(here.home, "node"));
        here.env.PATH += `:${here.home}/node/bin`;
      },
    ],
    [
      "in a folder a version manager made for that one version",
      (here) => {
        const prefix = join(here.home, "installs/npm-opencode-ai/1.14.33");
        byNpm(prefix);
        node(join(here.home, "node"));
        here.env.PATH = `${prefix}/bin:${here.home}/node/bin`;
      },
    ],
    ["put there by hand", (here) => void program(join(here.home, "bin/opencode"))],
    [
      "from npm, in a folder the person can't write",
      (here) => {
        const modules = join(fromNpm(here), "lib/node_modules");
        chmodSync(modules, 0o555);
        onTestFinished(() => chmodSync(modules, 0o755));
      },
    ],
    [
      "from its maker's script, in a folder the person can't write",
      (here) => {
        const folder = dirname(program(join(here.home, ".opencode/bin/opencode")));
        chmodSync(folder, 0o555);
        onTestFinished(() => chmodSync(folder, 0o755));
      },
    ],
    [
      "from npm, where npm is a version manager's stand-in",
      (here) => {
        const prefix = join(here.home, ".npm-global");
        byNpm(prefix);
        program(join(here.home, "shims/npm"));
        program(join(here.home, "shims/node"));
        here.env.PATH = `${prefix}/bin:${here.home}/shims`;
      },
    ],
  ])("#5658: a copy %s has only the version to update it to", async (_copy, put) => {
    const here = computer();
    put(here);
    await here.work.lookAll();
    expect(here.row()).toMatchObject({ programNeeds: "asks", updateTo: OPENCODE_VERSION });
    for (const none of ["canUpdate", "updateCommand", "homebrewAhead"])
      expect(here.row()).not.toHaveProperty(none);
    expect(await here.update()).toEqual(failed("not-supported"));
    expect([here.launches, here.fetched]).toEqual([[], []]);
    // One that is too new has its own line.
    here.looks.now = { found: true, untried: 2 };
    await here.work.lookAll();
    expect(here.row()).not.toHaveProperty("updateTo");
  });

  it("#5658: only a version that is new enough says it worked, whatever the installer said", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    const after = async (...looks: AgentLook[]) => {
      here.looks.next = [old()];
      const updating = here.update();
      const nth = here.launches.length;
      await until(() => expect(here.launches).toHaveLength(nth + 1));
      here.looks.next = looks;
      here.children[nth]!.exit(0);
      return updating;
    };
    expect(await after(old())).toEqual(failed("installer-failed"));
    expect(here.row()).toMatchObject({ programNeeds: "asks", canUpdate: true });
    expect(await after({ found: false })).toEqual(failed("installer-failed"));
    expect(await after({ found: true, couldNotLook: true })).toEqual(failed("installer-failed"));
    // Another one, too new for any bot, is no update either.
    expect(await after({ found: true, untried: 2 })).toEqual(failed("installer-failed"));
    // Its first start can be slow: a version that didn't come is asked for once more, not taken.
    expect(await after(unheard, unheard)).toEqual(failed("installer-failed"));
    expect(await after(unheard, usable)).toEqual(updated);
  });

  it("#5658: one that needs nothing, whose version isn't known or that is gone starts nothing", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    for (const [look, answer] of [
      [usable, { value: { result: "already" } }],
      [{ found: true, untried: 2 }, failed("not-supported")],
      [unheard, failed("cannot-start")],
      [{ found: true, couldNotLook: true }, failed("cannot-start")],
      [{ found: false }, failed("still-not-found")],
    ] as const) {
      here.looks.now = look;
      expect(await here.update()).toEqual(answer);
    }
    expect(here.launches).toEqual([]);
    expect(here.fetched).toEqual([]);
  });

  it("#5658: a copy that changed since the look is left alone", async () => {
    const here = computer();
    const path = program(join(here.home, ".opencode/bin/opencode"));
    here.meanwhile.do = () => void program(path, "#!/bin/sh\n# another\nexit 3\n");
    expect(await here.update()).toEqual(failed("cannot-start"));
    expect(here.launches).toEqual([]);
    expect(here.attempts()).toEqual([]);
  });

  it.each([
    ["1.0.215", true],
    ["1.1.65", true],
    ["1.2.0", undefined],
    ["1.15.13", undefined],
  ])(
    "#5658: says of OpenCode %s that its own chats won't show after it: %s",
    async (version, says) => {
      const here = computer();
      program(join(here.home, ".opencode/bin/opencode"));
      here.looks.now = old(version);
      await here.work.lookAll();
      expect(here.row()).toMatchObject({ canUpdate: true });
      expect(here.row().updateLosesChats).toBe(says);
      // Only the person can update that one, so nothing is pressed here.
      here.env.PATH = "";
      await here.work.lookAll();
      expect(here.row()).not.toHaveProperty("updateLosesChats");
    },
  );

  it("#5658: runs one at a time with an install, and leaves one from elsewhere to end", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    const first = here.update();
    const second = here.update();
    const installing = here.install();
    await until(() => expect(here.launches).toHaveLength(1));
    // Another copy of the app holds the lock: the lock's tool started nothing.
    here.children[0]!.exit(LOCK_BUSY);
    expect(await Promise.all([first, second, installing])).toEqual([
      ...[failed("busy"), failed("busy"), failed("busy")],
    ]);
    expect(here.launches).toHaveLength(1);
  });

  it("#5658: past its time limit it says so and is left to end; no second one starts beside it", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    here.clock.advance(INSTALL_LIMIT_MS);
    expect(await updating).toEqual(failed("timed-out"));
    expect(here.row()).not.toHaveProperty("updating");
    expect(await here.update()).toEqual(failed("busy"));
    expect(here.launches).toHaveLength(1);
  });

  it("#5658: while it runs no look is made, and a bot that starts waits for its end or its own Stop", async () => {
    const here = computer("linux");
    program(join(here.home, ".opencode/bin/opencode"));
    const bot = () => {
      const stop = new AbortController();
      const state = { goes: false, stop: () => stop.abort() };
      void here.work.updated("opencode", stop.signal).then(() => (state.goes = true));
      return state;
    };
    const before = bot();
    await until(() => expect(before.goes).toBe(true));
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    const [waits, stopped] = [bot(), bot()];
    const { made } = here.looks;
    here.work.followed();
    const look = (more: object) =>
      here.work.callers["agents.look"]!({ fresh: true, ...more }, new AbortController().signal);
    await look({});
    expect(await look({ subscription: "opencode" })).toMatchObject({ value: { state: "ready" } });
    expect(here.looks.made).toBe(made);
    stopped.stop();
    await until(() => expect(stopped.goes).toBe(true));
    expect(waits.goes).toBe(false);
    here.looks.now = usable;
    here.children[0]!.exit(0);
    expect(await updating).toEqual(updated);
    await until(() => expect(waits.goes).toBe(true));
  });

  const LIST = "allow-scripts=node-pty@1.0.0,opencode-ai";
  type Knows = Here["npm"]["knows"];
  it.each<[string, boolean, (here: Here, prefix: string) => void, Knows?]>([
    ["nothing set, npm 12", true, () => {}],
    ["nothing set, npm 10", true, () => {}, "one"],
    ["nothing set, npm 6", true, () => {}, "first"],
    ["scripts off in the person's file", false, ({ home }) => npmrc(home, "ignore-scripts=true")],
    [
      "scripts off in the person's file, npm 6",
      false,
      ({ home }) => npmrc(home, "ignore-scripts=true"),
      "first",
    ],
    [
      "scripts off in the file of the folder the copy is in",
      false,
      (_here, prefix) => npmrc(join(prefix, "etc"), "ignore-scripts=true", "npmrc"),
    ],
    [
      "scripts off in npm's own file, the copy in another folder",
      false,
      (here) => {
        const other = join(here.home, ".npm-global");
        byNpm(other);
        node(join(here.home, "node-22"));
        npmrc(join(here.home, "node-22/etc"), "ignore-scripts=true", "npmrc");
        here.env.PATH = `${other}/bin:${here.home}/node-22/bin`;
      },
    ],
    ["scripts off by a variable", false, ({ env }) => (env.NPM_CONFIG_IGNORE_SCRIPTS = "true")],
    ["a list of the person's own with it", true, ({ home }) => npmrc(home, LIST)],
    [
      "a list with it at this version",
      true,
      ({ home }) => npmrc(home, "allow-scripts=opencode-ai@1.19.5 || 1.19.6"),
    ],
    ["a list without it", false, ({ home }) => npmrc(home, "allow-scripts=node-pty")],
    [
      "a list with it at another version",
      false,
      ({ home }) => npmrc(home, "allow-scripts=opencode-ai@1.19.5"),
    ],
    [
      "each package to be looked at first",
      false,
      ({ home }) => npmrc(home, "strict-allow-scripts=true"),
    ],
    ["no answer that can be used", false, ({ npm }) => (npm.code = 1)],
  ])("#5658: %s: npm is asked, and Update is there: %s", async (_name, can, put, knows = "all") => {
    const here = computer();
    const prefix = fromNpm(here);
    here.npm.knows = knows;
    put(here, prefix);
    await here.work.lookAll();
    expect(here.npm.asked.length).toBeGreaterThan(0);
    for (const { args } of here.npm.asked) expect(args.slice(0, 2)).toEqual(["config", "get"]);
    const row = here.row();
    expect([row.canUpdate, row.updateCommand === undefined, row.updateTo]).toEqual(
      can ? [true, false, undefined] : [undefined, true, OPENCODE_VERSION],
    );
    const pressed = here.update();
    if (!can) expect(await pressed).toEqual(failed("not-supported"));
    else {
      await until(() => expect(here.launches).toHaveLength(1));
      here.looks.now = usable;
      here.children[0]!.exit(0);
      expect(await pressed).toEqual(updated);
    }
    expect(here.launches).toHaveLength(can ? 1 : 0);
  });

  it("#5658: npm is asked with what the update runs with, and only for a copy from npm that is too old", async () => {
    const here = computer();
    const prefix = fromNpm(here);
    here.env.npm_config_registry = "http://127.0.0.1:9/";
    here.looks.now = usable;
    await here.work.lookAll();
    expect(here.npm.asked).toEqual([]);
    here.looks.now = old();
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    const { command, env } = here.launches[0]!;
    expect(command).toBe("/usr/bin/lockf");
    expect(env).toMatchObject({ HOME: here.home, npm_config_registry: "http://127.0.0.1:9/" });
    for (const each of here.npm.asked) {
      expect(each.command).toBe(join(prefix, "bin/npm"));
      expect(each.env).toEqual(env);
    }
    here.children[0]!.exit(1);
    await updating;
    const { length } = here.npm.asked;
    program(join(here.home, ".opencode/bin/opencode"));
    here.env.PATH = join(here.home, ".opencode/bin");
    await here.work.lookAll();
    expect(here.row()).toMatchObject({ canUpdate: true });
    expect(here.npm.asked).toHaveLength(length);
  });

  it("#5658: an npm that doesn't answer in time is ended, and counts as one that runs no scripts", async () => {
    const here = computer();
    fromNpm(here);
    here.npm.hangs = true;
    const looking = here.work.lookAll();
    await until(() => expect(here.npm.asked).toHaveLength(2));
    here.clock.advance(NPM_ASK_MS);
    await looking;
    expect(here.npm.stopped).toBe(2);
    expect(here.row()).toMatchObject({ updateTo: OPENCODE_VERSION });
    expect(here.row()).not.toHaveProperty("canUpdate");
  });

  it("#5658: scripts turned off between the look and the start: nothing is started, and the row says so", async () => {
    const here = computer("linux");
    fromNpm(here);
    // The look of the press asks twice; it is set before the copy is read again.
    const { asked } = here.npm;
    const push = asked.push.bind(asked);
    asked.push = (...calls) => {
      if (asked.length === 2) npmrc(here.home, "ignore-scripts=true");
      return push(...calls);
    };
    expect(await here.update()).toEqual(failed("cannot-start"));
    expect(here.launches).toEqual([]);
    expect(here.row()).toMatchObject({ programNeeds: "asks", updateTo: OPENCODE_VERSION });
    expect(here.row()).not.toHaveProperty("canUpdate");
  });

  it("#5658: waits until no bot is at work on it, says so, and starts nothing before that", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    const first = here.bot();
    first.begins();
    const updating = here.update();
    await until(() => expect(here.row()).toMatchObject({ updateWaits: true }));
    expect(here.row()).toMatchObject({ programNeeds: "asks", canUpdate: true, installing: false });
    expect(here.row()).not.toHaveProperty("updating");
    // A second press is the same one.
    const again = here.update();
    const stillWaits = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(here.row()).toMatchObject({ updateWaits: true });
      expect([here.launches, here.fetched]).toEqual([[], []]);
    };
    // One that waits for an answer is at work too.
    first.asks();
    await stillWaits();
    // Looks go on meanwhile, and its row stays as it is.
    const { made } = here.looks;
    const looking = here.work.callers["agents.look"]!(
      { fresh: true },
      new AbortController().signal,
    );
    expect(here.row()).toMatchObject({ state: "ready", canUpdate: true, updateWaits: true });
    await looking;
    expect(here.looks.made).toBe(made + 1);
    const second = here.bot();
    second.begins();
    first.ends();
    await stillWaits();
    second.ends();
    await until(() => expect(here.launches).toHaveLength(1));
    expect(here.row()).toMatchObject({ updating: true });
    expect(here.row()).not.toHaveProperty("updateWaits");
    let goes: number | undefined;
    void here.work.updated("opencode", new AbortController().signal).then((ran) => (goes = ran));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(goes).toBeUndefined();
    here.looks.now = usable;
    here.children[0]!.exit(0);
    expect(await Promise.all([updating, again])).toEqual([updated, updated]);
    await until(() => expect(goes).toBe(1));
    expect(here.launches).toHaveLength(1);
  });

  it("#5658: a bot that starts while the update is made ready is waited for too", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    let began: ReturnType<Here["bot"]> | undefined;
    here.meanwhile.do = () => {
      if (began !== undefined) return;
      began = here.bot();
      began.begins();
    };
    const updating = here.update();
    await until(() => expect(here.row()).toMatchObject({ updateWaits: true }));
    expect([here.launches, here.attempts()]).toEqual([[], []]);
    began!.ends();
    await until(() => expect(here.launches).toHaveLength(1));
    here.looks.now = usable;
    here.children[0]!.exit(0);
    expect(await updating).toEqual(updated);
  });

  it("#5658: a run that is only queued doesn't hold it up, and begins after its end", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    const [first, queued] = [here.bot(), here.bot()];
    first.begins();
    const updating = here.update();
    await until(() => expect(here.row()).toMatchObject({ updateWaits: true }));
    first.ends();
    await until(() => expect(here.launches).toHaveLength(1));
    // Begun now, it waits for the update before its program starts.
    queued.begins();
    let goes: number | undefined;
    void here.work.updated("opencode", new AbortController().signal).then((ran) => (goes = ran));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(goes).toBeUndefined();
    here.looks.now = usable;
    here.children[0]!.exit(0);
    expect(await updating).toEqual(updated);
    await until(() => expect(goes).toBe(1));
  });

  it("#5658: waits for no bot on another program or on another computer", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    here.botOn("codex");
    here.bot().begins("codex");
    here.botOn("opencode", "studio");
    here.bot().begins();
    // One that began on another program goes on there, whatever its bot runs on since.
    here.botOn("opencode");
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    here.children[0]!.exit(1);
    expect(await updating).toEqual(failed("installer-failed"));
  });

  it("#5658: one updated by hand while it waited needs nothing more", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    const bot = here.bot();
    bot.begins();
    const updating = here.update();
    await until(() => expect(here.row()).toMatchObject({ updateWaits: true }));
    here.looks.now = usable;
    bot.ends();
    expect(await updating).toEqual({ value: { result: "already" } });
    expect(here.launches).toEqual([]);
  });

  it("#5658: an engine that starts again while it waits shows Update again", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    here.bot().begins();
    const updating = here.update();
    await until(() => expect(here.row()).toMatchObject({ updateWaits: true }));
    here.work.close();
    expect(await updating).toHaveProperty("refused");
    const next = here.engine();
    onTestFinished(() => next.close());
    await next.lookAll();
    expect(next.list()[0]).toMatchObject({ programNeeds: "asks", canUpdate: true });
    expect(next.list()[0]).not.toHaveProperty("updateWaits");
    expect(here.launches).toEqual([]);
  });

  it("#5658: one that ends partway and leaves the old copy has Update again", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    here.children[0]!.exit(1);
    expect(await updating).toEqual(failed("installer-failed"));
    expect(here.row()).toMatchObject({ programNeeds: "asks", canUpdate: true });
    expect(here.row()).not.toHaveProperty("updateBroke");
  });

  it("#5658: one that leaves nothing that starts says so, until a look finds that it does", async () => {
    const here = computer();
    const path = program(join(here.home, ".opencode/bin/opencode"));
    const broken: AgentLook = { found: true, couldNotLook: true };
    for (const code of [1, 0]) {
      const updating = here.update();
      const nth = here.launches.length;
      await until(() => expect(here.launches).toHaveLength(nth + 1));
      program(path, `#!/bin/sh\n# half ${code}\n`);
      here.looks.now = broken;
      here.children[nth]!.exit(code);
      expect(await updating).toEqual(failed("installer-failed"));
      expect(here.row()).toMatchObject({ programNeeds: "asks", canUpdate: true });
      expect(here.row()).toMatchObject({ updateBroke: true });
    }
    // Try again works from there, though nothing can be looked at.
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(3));
    here.looks.now = usable;
    here.children[2]!.exit(0);
    expect(await updating).toEqual(updated);
    for (const gone of ["updateBroke", "programNeeds"]) expect(here.row()).not.toHaveProperty(gone);
    expect(here.row()).toMatchObject({ state: "ready" });
  });

  it("#5658: one that leaves no program there says that it isn't there", async () => {
    const here = computer();
    program(join(here.home, ".opencode/bin/opencode"));
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    here.looks.now = { found: false };
    here.children[0]!.exit(1);
    expect(await updating).toEqual(failed("installer-failed"));
    expect(here.row()).toMatchObject({ state: "not-found" });
    for (const gone of ["updateBroke", "programNeeds"]) expect(here.row()).not.toHaveProperty(gone);
  });
});

/** Claude Code or Codex as its maker's installer puts it in `home`. */
function byMaker(home: string, agent: "claude" | "codex"): string {
  const file = program(
    join(
      home,
      agent === "claude"
        ? ".local/share/claude/versions/2.1.330"
        : ".codex/packages/standalone/releases/0.172.4/bin/codex",
    ),
  );
  link(file, join(home, `.local/bin/${agent}`));
  return file;
}
/** A copy Homebrew keeps under `at` in a folder of `here`, linked in its bin, from `tap`. */
function byBrew(here: Here, at: string, agent: string, tap: string | null, receipt: string): void {
  const file = program(join(here.home, "brew", at));
  link(file, join(here.home, "brew/bin", agent));
  const path = join(here.home, "brew", receipt, "INSTALL_RECEIPT.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ source: { tap } }));
}
/** An old one of `agent` on a computer of its own, found in `folder` of the person's home first. */
function oldOf(agent: "claude" | "codex", folder = ".local/bin", platform?: "linux") {
  const here = computer(platform, agent);
  here.env.PATH = [join(here.home, folder), join(here.home, "node/bin")].join(":");
  here.looks.now = agent === "claude" ? { ...usable, needs: "asks" } : old("0.172.4");
  return here;
}
/** `folder` of the person's home comes first on the PATH. */
const usePath = (here: Here, folder: string): void => {
  here.env.PATH = `${join(here.home, folder)}:${here.env.PATH}`;
};
const THE_PACKAGE = { claude: "@anthropic-ai/claude-code", codex: "@openai/codex" } as const;
const FROM = { claude: ASKS_FIRST_FROM, codex: CODEX_ASKS_FROM } as const;

describe("the update of an old Claude Code or Codex", () => {
  it("#5741: Claude Code from its own installer is updated by its own command, with nothing of a bot's", async () => {
    const here = oldOf("claude");
    byMaker(here.home, "claude");
    Object.assign(here.env, { DISABLE_UPDATES: "0", ANTHROPIC_MODEL: "opus", FOO: "bar" });
    await here.work.lookAll();
    expect(here.row()).toMatchObject({ canUpdate: true, updateCommand: "claude update" });
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    expect(here.launches[0]).toEqual({
      command: "/usr/bin/lockf",
      args: ["-k", "-s", "-t", "0", here.lockFile, `${here.home}/.local/bin/claude`, "update"],
      env: {
        ...{ HOME: here.home, LANG: "en_US.UTF-8", DISABLE_UPDATES: "0" },
        PATH: installPath(here.home),
      },
      cwd: dirname(here.lockFile),
    });
    expect([here.fetched, here.npm.asked]).toEqual([[], []]);
    here.looks.now = usable;
    here.children[0]!.exit(0);
    expect(await updating).toEqual(updated);
    expect(here.row()).not.toHaveProperty("programNeeds");
  });

  it("#5741: with updates of Claude Code turned off, only the person updates it, however it came", async () => {
    for (const [value, off] of [
      ["1", true],
      ["true", true],
      ["a value nobody knows", true],
      ["0", false],
      ["Off", false],
      ["", false],
    ] as const)
      for (const npm of [false, true]) {
        const here = oldOf("claude", npm ? "node/bin" : ".local/bin");
        if (npm) {
          node(join(here.home, "node"));
          byNpm(join(here.home, "node"), THE_PACKAGE.claude, "claude");
        } else byMaker(here.home, "claude");
        here.env.DISABLE_UPDATES = value;
        await here.work.lookAll();
        const { canUpdate, updateCommand, updateFrom } = here.row();
        expect([canUpdate, updateCommand === undefined, updateFrom]).toEqual(
          off ? [undefined, true, FROM.claude] : [true, false, undefined],
        );
        if (off) expect(await here.update()).toEqual(failed("not-supported"));
      }
  });

  it("#5741: Codex from its own installer is updated by that installer, once its newest version is known to be one tried here", async () => {
    const here = oldOf("codex");
    byMaker(here.home, "codex");
    await here.work.lookAll();
    expect(here.row()).toMatchObject({ canUpdate: true });
    expect(here.row().updateCommand).toBe(installLine("codex", "darwin"));
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    const latest = "https://releases.openai.com/codex/channels/latest";
    expect(here.fetched).toEqual([latest, INSTALLERS.codex!.url]);
    const { args, env } = here.launches[0]!;
    expect(args.slice(4, 6)).toEqual([here.lockFile, "/bin/bash"]);
    expect(env).toMatchObject({ HOME: here.home, CODEX_NON_INTERACTIVE: "1" });
    here.looks.now = usable;
    here.children[0]!.exit(0);
    expect(await updating).toEqual(updated);
  });

  it.each([
    ['{"tag_name":"rust-v1.0.0"}', "not-supported"],
    ['{"tag_name":"rust-v10.2.0"}', "not-supported"],
    ['{"tag_name":"0.180.0"}', "not-supported"],
    ["{}", "not-supported"],
    ["<html>", "not-supported"],
  ])("#5741: Codex's installer isn't run where its maker says %s", async (says, reason) => {
    const here = oldOf("codex");
    byMaker(here.home, "codex");
    here.newest.says = says;
    expect(await here.update()).toEqual(failed(reason));
    expect(here.launches).toEqual([]);
    expect(here.attempts()).toEqual([]);
  });

  it.each(["claude", "codex"] as const)(
    "#5741: %s from npm is updated by npm to its newest within the number tried",
    async (agent) => {
      const here = oldOf(agent, "node/bin");
      const prefix = join(here.home, "node");
      node(prefix);
      byNpm(prefix, THE_PACKAGE[agent], agent);
      const named = agent === "claude" ? `${THE_PACKAGE.claude}@2` : `${THE_PACKAGE.codex}@0`;
      // Only Claude Code's has a script that has to run.
      const scripts = agent === "claude" ? [`--allow-scripts=${THE_PACKAGE.claude}`] : [];
      await here.work.lookAll();
      expect(here.row()).toMatchObject({
        canUpdate: true,
        updateCommand: ["npm install -g", ...scripts, named].join(" "),
      });
      const updating = here.update();
      await until(() => expect(here.launches).toHaveLength(1));
      expect(here.launches[0]!.args.slice(5)).toEqual([
        ...[`${prefix}/bin/npm`, "install", "-g", "--prefix", prefix, ...scripts, named],
      ]);
      here.looks.now = usable;
      here.children[0]!.exit(0);
      expect(await updating).toEqual(updated);
      expect(here.fetched).toEqual([]);
    },
  );

  it("#5741: with npm's scripts off Claude Code is only the person's to update, and Codex, which has none, isn't", async () => {
    for (const agent of ["claude", "codex"] as const) {
      const here = oldOf(agent, "node/bin");
      node(join(here.home, "node"));
      byNpm(join(here.home, "node"), THE_PACKAGE[agent], agent);
      npmrc(here.home, "ignore-scripts=true");
      await here.work.lookAll();
      const { canUpdate, updateFrom } = here.row();
      expect([canUpdate, updateFrom]).toEqual(
        agent === "claude" ? [undefined, FROM.claude] : [true, undefined],
      );
      expect(here.npm.asked).toHaveLength(agent === "claude" ? 2 : 0);
    }
  });

  it.each<[string, "claude" | "codex", string, (here: Here) => void]>([
    [
      "Homebrew",
      "claude",
      "brew upgrade --cask claude-code",
      (here) =>
        byBrew(
          here,
          "Caskroom/claude-code/2.1.330/claude",
          "claude",
          "homebrew/cask",
          "Caskroom/claude-code/.metadata",
        ),
    ],
    [
      "Homebrew's newest",
      "claude",
      "brew upgrade --cask claude-code@latest",
      (here) =>
        byBrew(
          here,
          "Caskroom/claude-code@latest/2.1.330/claude",
          "claude",
          "homebrew/cask",
          "Caskroom/claude-code@latest/.metadata",
        ),
    ],
    [
      "Homebrew",
      "codex",
      "brew upgrade --cask codex",
      (here) =>
        byBrew(
          here,
          "Caskroom/codex/0.172.4/bin/codex",
          "codex",
          "homebrew/cask",
          "Caskroom/codex/.metadata",
        ),
    ],
    [
      "pnpm",
      "codex",
      "pnpm add -g @openai/codex@0",
      (here) => program(join(here.home, "brew/pnpm/codex")) && usePath(here, "brew/pnpm"),
    ],
    [
      "bun",
      "codex",
      "bun install -g @openai/codex@0",
      (here) => program(join(here.home, ".bun/bin/codex")) && usePath(here, ".bun/bin"),
    ],
    [
      "bun",
      "claude",
      `bun remove -g @anthropic-ai/claude-code && ${installLine("claude", "darwin")}`,
      (here) => program(join(here.home, ".bun/bin/claude")) && usePath(here, ".bun/bin"),
    ],
  ])("#5741: a copy from %s of %s has its command and no Update", async (_, agent, line, put) => {
    const here = oldOf(agent, "brew/bin");
    put(here);
    await here.work.lookAll();
    expect(here.row()).toMatchObject({ programNeeds: "asks", updateCommand: line });
    expect(here.row()).not.toHaveProperty("canUpdate");
    expect(await here.update()).toEqual(failed("not-supported"));
    expect([here.launches, here.fetched]).toEqual([[], []]);
  });

  it.each<[string, string, (here: Here) => void]>([
    ["its installer", installLine("claude", "darwin")!, (here) => byMaker(here.home, "claude")],
    [
      "Homebrew",
      "brew reinstall --cask claude-code",
      (here) => {
        const at = "Caskroom/claude-code";
        byBrew(here, `${at}/2.1.330/claude`, "claude", "homebrew/cask", `${at}/.metadata`);
        usePath(here, "brew/bin");
      },
    ],
    [
      "npm",
      "npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@2",
      (here) => {
        node(join(here.home, "node"));
        byNpm(join(here.home, "node"), "@anthropic-ai/claude-code", "claude");
        usePath(here, "node/bin");
      },
    ],
    [
      "nowhere known",
      installLine("claude", "darwin")!,
      (here) => program(join(here.home, ".local/bin/claude")),
    ],
  ])(
    "#8989: a Claude Code from %s that doesn't start is installed again as it came, and never by the engine",
    async (_, line, put) => {
      const here = oldOf("claude");
      put(here);
      here.looks.now = { found: true, couldNotLook: true, brokenCopy: "file" };
      /** `made` looks in all, the last of them the second try of its look. */
      const looking = async <T>(looked: Promise<T>, made: number) => {
        await until(() => expect(here.looks.made).toBe(made - 1));
        await until(() => {
          here.clock.advance(START_AGAIN_MS);
          expect(here.looks.made).toBe(made);
        });
        return looked;
      };
      await looking(here.work.lookAll(), 2);
      expect(here.row()).toMatchObject({ doesntStart: true, installCommand: line });
      expect(await looking(here.install(), 4)).toEqual(failed("cannot-start"));
      expect([here.launches, here.fetched]).toEqual([[], []]);
    },
  );

  it.each<[string, "claude" | "codex", (here: Here) => void]>([
    ["a launcher of the person's own", "claude", (h) => program(join(h.home, ".local/bin/claude"))],
    [
      "a link of the person's own to one version",
      "claude",
      (here) => {
        link(byMaker(here.home, "claude"), join(here.home, "mine/claude"));
        usePath(here, "mine");
      },
    ],
    [
      "a folder of versions that can't be written to",
      "claude",
      (here) => {
        byMaker(here.home, "claude");
        const folder = join(here.home, ".local/share/claude/versions");
        chmodSync(folder, 0o555);
        onTestFinished(() => chmodSync(folder, 0o755));
      },
    ],
    [
      "a folder of links that can't be written to",
      "codex",
      (here) => {
        byMaker(here.home, "codex");
        const folder = join(here.home, ".local/bin");
        chmodSync(folder, 0o555);
        onTestFinished(() => chmodSync(folder, 0o755));
      },
    ],
    [
      "another Homebrew tap",
      "codex",
      (here) => {
        const at = "Caskroom/codex";
        byBrew(here, `${at}/0.172.4/bin/codex`, "codex", "somebody/tap", `${at}/.metadata`);
        usePath(here, "brew/bin");
      },
    ],
    [
      "Homebrew's former formula",
      "codex",
      (here) => {
        const keg = "Cellar/codex/0.172.4";
        byBrew(here, `${keg}/bin/codex`, "codex", "homebrew/core", keg);
        usePath(here, "brew/bin");
      },
    ],
  ])(
    "#5741: %s of %s is only the person's to update, to a version or a later one",
    async (_, agent, put) => {
      const here = oldOf(agent);
      put(here);
      await here.work.lookAll();
      expect(here.row()).toMatchObject({ programNeeds: "asks", updateFrom: FROM[agent] });
      for (const none of ["canUpdate", "updateCommand", "updateTo", "homebrewAhead"])
        expect(here.row()).not.toHaveProperty(none);
      expect(await here.update()).toEqual(failed("not-supported"));
      expect([here.launches, here.fetched]).toEqual([[], []]);
    },
  );

  it("#5741: a newest version that no bot runs on says so in the words there are, and never that it worked", async () => {
    for (const [after, says] of [
      [old("0.172.9"), { programNeeds: "asks", canUpdate: true }],
      [{ found: true, untried: 1 }, { programUntried: 1 }],
      [{ found: true, couldNotLook: true }, { updateBroke: true }],
    ] as [AgentLook, object][]) {
      const here = oldOf("codex");
      byMaker(here.home, "codex");
      const updating = here.update();
      await until(() => expect(here.launches).toHaveLength(1));
      here.looks.now = after;
      here.children[0]!.exit(0);
      expect(await updating).toEqual(failed("installer-failed"));
      expect(here.row()).toMatchObject(says);
    }
  });

  it("#8989: one that doesn't start after its update says that the update didn't work, not that it doesn't start", async () => {
    const here = oldOf("claude");
    byMaker(here.home, "claude");
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    here.looks.now = { found: true, couldNotLook: true, brokenCopy: "file" };
    here.children[0]!.exit(0);
    let ended: unknown;
    void updating.then((answer) => (ended = answer));
    await until(() => {
      here.clock.advance(START_AGAIN_MS);
      expect(ended).toEqual(failed("installer-failed"));
    });
    const says = { state: "ready", checkFailed: "could-not-look", updateBroke: true };
    expect(here.row()).toMatchObject(says);
    expect(here.row()).not.toHaveProperty("doesntStart");
  });

  it.each(["claude", "codex"] as const)(
    "#5741: %s waits for a bot at work on it, and isn't looked at while it is updated, as OpenCode",
    async (agent) => {
      const here = oldOf(agent);
      byMaker(here.home, agent);
      const { receipt } = here.record.commit({
        ...{ id: "add-work", kind: "subscription.add", at: 1 },
        payload: { agent, name: "Work", home: tempDir("work-") },
      });
      expect(receipt.error).toBeNull();
      const work = receipt.made[0] as string;
      const look = (more: object) =>
        here.work.callers["agents.look"]!({ fresh: true, ...more }, new AbortController().signal);
      const says = { state: "ready", programNeeds: "asks", canUpdate: true };
      await here.work.lookAll();
      expect(here.row()).toMatchObject(says);
      const bot = here.bot();
      bot.begins();
      const updating = here.update();
      await until(() => expect(here.row()).toMatchObject({ updateWaits: true }));
      expect([here.launches, here.fetched]).toEqual([[], []]);
      // Its row stays as it is through a look.
      const looking = look({});
      expect(here.row()).toMatchObject({ ...says, updateWaits: true });
      await looking;
      bot.ends();
      await until(() => expect(here.launches).toHaveLength(1));
      const { made } = here.looks;
      let goes = false;
      void here.work.updated(agent, new AbortController().signal).then(() => (goes = true));
      await look({});
      expect(await look({ subscription: agent })).toMatchObject({ value: { state: "ready" } });
      // One of the person's others on it wasn't looked at yet.
      expect(await look({ subscription: work })).toMatchObject({ value: { state: "unchecked" } });
      expect(here.row()).toMatchObject({ ...says, updating: true });
      expect(here.row()).not.toHaveProperty("updateLosesChats");
      expect([here.looks.made, goes]).toEqual([made, false]);
      here.looks.now = usable;
      here.children[0]!.exit(0);
      expect(await updating).toEqual(updated);
      await until(() => expect(goes).toBe(true));
      expect(await look({ subscription: work })).toMatchObject({ value: { state: "ready" } });
    },
  );
});
