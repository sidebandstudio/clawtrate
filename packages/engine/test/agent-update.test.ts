// The update of an OpenCode that is too old for a bot: which copies the engine can update, the one
// command each starts, how it waits for bots at work, and what says that it worked. No program is
// ever started: the installer's start and npm's answers are stand-ins, the look's answers are the
// test's, and every program is a file in a temporary folder that nothing runs.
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
import type { AgentAdapter, AgentLook, ProgramCall, ProgramLaunch } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  INSTALL_LOCKS,
  INSTALLERS,
  installLockFile,
  LOCK_BUSY,
  startRecord,
} from "../src/agents/install.ts";
import { OPENCODE_LINES, OPENCODE_VERSION } from "../src/agents/installers.ts";
import {
  createAgentWork,
  INSTALL_HOLD_MS,
  INSTALL_LIMIT_MS,
  NPM_ASK_MS,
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
/** OpenCode as npm puts it in `prefix`. */
function byNpm(prefix: string): string {
  const file = program(join(prefix, "lib/node_modules/opencode-ai/bin/opencode"));
  link("../lib/node_modules/opencode-ai/bin/opencode", join(prefix, "bin/opencode"));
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

function computer(platform: "darwin" | "linux" = "darwin") {
  const home = realpathSync(tempDir("person-"));
  const cwd = tempDir("engine-home-");
  const path = recordPath();
  const record = testRecord(path, { deciders: subscriptionDeciders({ engineHome: cwd }) });
  /** The one bot, on `agent`, working on the computer `on`, or here. */
  const botOn = (agent: string, on: string | null = null) => {
    const db = new DatabaseSync(path);
    db.prepare(
      `UPDATE bots SET agent = ?1, subscription = ?1, works_on = ?2, model = 'some/model',
         model_subscription = ?1`,
    ).run(agent, on);
    db.close();
  };
  botOn("opencode");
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
  const openCode: AgentAdapter = {
    kind: "opencode",
    capabilities: () => ({
      canSteer: false,
      canResumeAfterRestart: true,
      permissionModes: [],
      hasSpeedOption: false,
    }),
    openSession: () => Promise.reject(new Error("no session here")),
    look: async () => {
      looks.made += 1;
      return looks.next.shift() ?? looks.now;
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
      agents: new Map([["opencode", openCode]]),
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
              yield SCRIPT;
            })(),
          };
        },
      },
    });
  const work = engine();
  onTestFinished(() => work.close());
  const call = (kind: string) =>
    work.callers[kind]!({ agent: "opencode" }, new AbortController().signal);
  const lockFile = installLockFile(INSTALL_LOCKS[platform]!, home, INSTALLERS.opencode!);
  return {
    ...{ home, env, work, clock, launches, children, fetched, looks, meanwhile, lockFile },
    ...{ record, bot, botOn, npm, engine },
    update: () => call("agent.update"),
    install: () => call("agent.install"),
    row: () => work.list()[0]!,
    records: () => startRecord(dirname(lockFile), INSTALLERS.opencode!.starts).names(),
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

/** OpenCode as its maker's script puts it in the home of `here`. */
const fromScript = (here: Here): string => program(join(here.home, ".opencode/bin/opencode"));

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

  it("#5588: on Linux an update by npm ends by the system after an hour, as an install does", async () => {
    const here = computer("linux");
    const prefix = join(here.home, ".npm-global");
    byNpm(prefix);
    node(prefix);
    here.env.PATH = `${prefix}/bin`;
    const updating = here.update();
    await until(() => expect(here.launches).toHaveLength(1));
    const { command, args } = here.launches[0]!;
    const all = [command, ...args];
    const at = all.indexOf(here.lockFile);
    expect(at).toBeGreaterThan(0);
    expect(all.slice(at + 1, at + 7)).toEqual([
      ...["/usr/bin/timeout", "-k", "10", "3600"],
      ...[`${prefix}/bin/npm`, "install"],
    ]);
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

  it.each([
    ["linux", "npm", fromNpm],
    ["darwin", "npm", fromNpm],
    ["linux", "its maker's script", fromScript],
    ["darwin", "its maker's script", fromScript],
  ] as const)(
    "#5459: on %s, one of a copy from %s, cut off with its engine, never has the next engine offer Set up over that copy",
    async (platform, _by, put) => {
      const here = computer(platform);
      put(here);
      await here.work.lookAll();
      expect(here.row()).toMatchObject({ state: "ready", canUpdate: true });
      void here.update();
      await until(() => expect(here.launches).toHaveLength(1));
      here.work.close();
      here.children[0]!.exit(null);
      expect(here.records()).toHaveLength(1);
      here.clock.advance(INSTALL_HOLD_MS);
      here.looks.now = { found: true, couldNotLook: true };
      const next = here.engine();
      onTestFinished(() => next.close());
      const row = () => next.list()[0]!;
      const unchecked = {
        ...{ state: "unchecked", canInstall: false },
        ...{ installUnfinished: false, installing: false },
      };
      const { fetched } = here;
      const before = fetched.length;
      for (let looks = 0; looks < 2; looks++) {
        await next.lookAll();
        expect(row()).toMatchObject(unchecked);
      }
      // Asked for all the same, as by an app from before: nothing is fetched or started.
      await next.callers["agent.install"]!({ agent: "opencode" }, new AbortController().signal);
      expect(here.launches).toHaveLength(1);
      expect(fetched).toHaveLength(before);
      expect(row()).toMatchObject(unchecked);
      // A look that finds it leaves nothing on record.
      here.looks.now = usable;
      await next.lookAll();
      expect(row()).toMatchObject({ state: "ready" });
      const starts = join(dirname(here.lockFile), INSTALLERS.opencode!.starts);
      expect(readdirSync(starts)).toEqual([]);
    },
  );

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
