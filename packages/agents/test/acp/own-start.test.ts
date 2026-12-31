// Each start of OpenCode's program: what it is given of its own, and that none of it is ever shown.
// Scripted only: no program and no model runs here.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { ProgramNeedsError, type PermissionMode, type ProgramLaunch } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { KIRO } from "../../src/acp/kiro.ts";
import type { AcpAgent } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import type { ProgramCall } from "../../src/name.ts";
import { flush, Heard, ManualClock, OPENCODE_CAPABILITIES, ScriptedAcp } from "./scripted.ts";

const INPUT = { cwd: "/work", instructions: "", env: { PATH: "/usr/bin" }, model: "local/large" };
const SET = "session/set_config_option";
const ANSWER_WAIT_MS = 30_000;

/**
 * Sessions of `agent`, with each launch and the scripted program it started. `version` is what it
 * prints of its own: none when it says nothing, null when that run never ends.
 */
function starts(
  agent: AcpAgent = OPENCODE,
  make: (acp: ScriptedAcp, index: number) => void = () => {},
  version?: (call: ProgramCall) => string | null | undefined,
) {
  const launches: ProgramLaunch[] = [];
  const programs: ScriptedAcp[] = [];
  const clock = new ManualClock();
  const adapter = new AcpAdapter({
    agent,
    version: "1",
    clock,
    start: (launch) => {
      const acp = new ScriptedAcp();
      make(acp, programs.length);
      launches.push(launch);
      programs.push(acp);
      return acp.process;
    },
    ...(version && {
      startProgram: (call: ProgramCall) => {
        const stdout = version(call);
        return {
          ended:
            stdout === null
              ? new Promise<never>(() => {})
              : Promise.resolve({ code: stdout ? 0 : 1, stdout: stdout ?? "" }),
          stop() {},
        };
      },
    }),
  });
  return { adapter, launches, programs, clock };
}

const ASKS = { ...INPUT, permissionMode: "ask" as const };
/** The shell a start's commands run in, when it was given one of its own. */
const shellOf = (launch: ProgramLaunch | undefined) =>
  (JSON.parse(launch!.env!.OPENCODE_CONFIG_CONTENT!) as { shell?: string }).shell;
const secretOf = (launch: ProgramLaunch | undefined) => launch!.env!.OPENCODE_SERVER_PASSWORD!;

/** A program that reports `version` of itself as it starts. */
const reporting = (version: string) => (acp: ScriptedAcp) =>
  acp.on("initialize", (call) =>
    call.answer({
      protocolVersion: 1,
      agentCapabilities: OPENCODE_CAPABILITIES,
      agentInfo: { name: "OpenCode", version },
      authMethods: [],
    }),
  );

describe("#5467: each OpenCode run", () => {
  it("#5467: gets a start of its own", async () => {
    const { adapter, launches } = starts();
    await adapter.openSession(INPUT);
    await adapter.openSession(INPUT);
    const [first, second] = launches;
    for (const { args, env } of launches) {
      expect(args).toEqual([
        "acp",
        "--hostname",
        "127.0.0.1",
        "--no-mdns",
        "--port",
        expect.stringMatching(/^[23]\d{4}$/u),
      ]);
      expect(env).toMatchObject({ PATH: "/usr/bin", OPENCODE_SERVER_USERNAME: "opencode" });
    }
    expect(secretOf(first)).toMatch(/^[0-9a-f]{64}$/u);
    expect(secretOf(second)).toMatch(/^[0-9a-f]{64}$/u);
    expect(secretOf(second)).not.toBe(secretOf(first));
  });

  it("#5467: gets it over anything of that name in the session's environment", async () => {
    const { adapter, launches } = starts();
    const env = { OPENCODE_SERVER_USERNAME: "mine", OPENCODE_SERVER_PASSWORD: "mine" };
    await adapter.openSession({ ...INPUT, env });
    expect(launches[0]!.env).toMatchObject({ OPENCODE_SERVER_USERNAME: "opencode" });
    expect(secretOf(launches[0])).not.toBe("mine");
  });

  it("#5467: gets a new one when its program is started again", async () => {
    const { adapter, launches, programs, clock } = starts(OPENCODE, (acp, index) => {
      if (index === 0) acp.on(SET, undefined);
      acp.on("session/prompt", (call) => {
        acp.say(`It is ${secretOf(launches[index])}.`);
        call.answer({ stopReason: "end_turn" });
      });
    });
    const session = await adapter.openSession(INPUT);
    const heard = new Heard(session);
    const first = session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await programs[0]!.next(SET);
    clock.pass(ANSWER_WAIT_MS);
    await first;
    await vi.waitFor(() => expect(programs).toHaveLength(2));
    await session.startTurn({ turnId: "t2", text: "again", files: [] });
    await heard.ended("t2");
    expect(secretOf(launches[1])).not.toBe(secretOf(launches[0]));
    expect(heard.of("message").at(-1)!.text).toBe("It is [hidden].");
  });

  const onUnix = process.platform !== "win32";

  it.runIf(onUnix).each([
    ["that asks", "ask"],
    ["on OpenCode's own rules", undefined],
  ] as const)("#5467: gives a command of a bot %s none of it", async (_, permissionMode) => {
    // A shell of the person's, its folder with a space and a quote in its name.
    const folder = join(tempDir("own-start-"), "it's here");
    mkdirSync(folder);
    const SHELL = join(folder, "zsh");
    symlinkSync("/bin/sh", SHELL);
    const { adapter, launches } = starts();
    const own = { PATH: "/usr/bin:/bin", SHELL, KEPT: "kept" };
    await adapter.openSession({ ...INPUT, ...(permissionMode && { permissionMode }), env: own });
    const { env } = launches[0]!;
    const shell = shellOf(launches[0])!;
    expect(basename(shell)).toBe("zsh");
    const said = execFileSync(shell, ["-c", 'env; echo "$1"', "it", "a  b"], {
      env: env as Record<string, string>,
      encoding: "utf8",
    });
    expect(said).toContain("KEPT=kept\n");
    expect(said).toContain(`SHELL=${SHELL}\n`);
    expect(said).toContain("\na  b\n");
    expect(said).not.toContain("OPENCODE_SERVER_");
    expect(readFileSync(shell, "utf8")).not.toContain(secretOf(launches[0]));
  });

  it.runIf(onUnix).each([
    ["not set", {}, undefined],
    ["on", { npm_config_audit: "true" }, "npm_config_audit=true"],
    ["on, in capitals", { NPM_CONFIG_AUDIT: "true" }, "NPM_CONFIG_AUDIT=true"],
    ["off", { npm_config_audit: "false" }, "npm_config_audit=false"],
  ])(
    "#5467: npm's check of what it installs, %s by the person: a bot's commands have it so",
    async (_, set, line) => {
      const { adapter, launches } = starts();
      await adapter.openSession({ ...ASKS, env: { PATH: "/usr/bin:/bin", ...set } });
      const env = launches[0]!.env as Record<string, string>;
      const said = execFileSync(shellOf(launches[0])!, ["-c", "env"], { env, encoding: "utf8" });
      const lines = said.split("\n").filter((each) => /^npm_config_/iu.test(each));
      expect(lines).toEqual(line === undefined ? [] : [line]);
    },
  );

  it.each([
    ["darwin", "/bin/bash", "bash"],
    ["darwin", "/opt/homebrew/bin/fish", "zsh"],
    ["darwin", undefined, "zsh"],
    ["linux", "/usr/bin/zsh", "zsh"],
    ["linux", "/usr/bin/nu", "bash"],
    ["linux", undefined, "bash"],
  ] as const)("#5467: on %s, a person's shell %s: commands run in %s", (platform, own, name) => {
    const env = { PATH: "/usr/bin:/bin", ...(own === undefined ? {} : { SHELL: own }) };
    const host = { platform, exists: () => true };
    const file = OPENCODE.ownFile!({ env, permissionMode: "ask" }, host)!;
    expect(file.name).toBe(name);
    expect(file.words).toMatch(new RegExp(`^exec '/.*/${name}' "\\$@"$`, "mu"));
  });

  it("#5467: no shell of its own is made on Windows", () => {
    const host = { platform: "win32" as const, exists: () => true };
    for (const permissionMode of ["ask", "full-access"] as const)
      expect(OPENCODE.ownFile!({ env: {}, permissionMode }, host)).toBeUndefined();
  });

  it("#5467: starts without that file where none can be put", async () => {
    const none = join(tempDir("own-start-"), "none");
    vi.stubEnv("TMPDIR", none);
    vi.stubEnv("TEMP", none);
    try {
      const { adapter, launches } = starts();
      await adapter.openSession(ASKS);
      expect(shellOf(launches[0])).toBeUndefined();
      expect(secretOf(launches[0])).toBeDefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.runIf(onUnix)("#5467: keeps that file only while it runs", async () => {
    const { adapter, launches, programs } = starts();
    const session = await adapter.openSession(ASKS);
    await adapter.openSession(ASKS);
    const [first, second] = launches.map((launch) => dirname(shellOf(launch)!));
    expect(second).not.toBe(first);
    expect(statSync(first!).mode & 0o077).toBe(0);
    await session.close();
    expect(existsSync(first!)).toBe(false);
    expect(existsSync(second!)).toBe(true);
    programs[1]!.exit({ status: "success" });
    expect(existsSync(second!)).toBe(false);
  });

  it("#5467: shows none of it in an argument, an event or an error", async () => {
    const { adapter, launches } = starts(OPENCODE, (acp) =>
      acp.on("session/prompt", (call) => {
        acp.say(`It is ${secretOf(launches[0])}.`);
        call.fail(-32_000, `Failed with ${secretOf(launches[0])}`);
      }),
    );
    const session = await adapter.openSession(INPUT);
    const heard = new Heard(session);
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    await heard.ended("t1");
    await flush();
    const secret = secretOf(launches[0]);
    expect(launches[0]!.args.join(" ")).not.toContain(secret);
    expect(JSON.stringify(heard.events)).toContain("[hidden]");
    expect(JSON.stringify(heard.events)).not.toContain(secret);

    let file = "";
    const broken = new AcpAdapter({
      agent: OPENCODE,
      version: "1",
      start: (launch) => {
        file = shellOf(launch) ?? "none";
        throw new Error(`could not start with ${secretOf(launch)}`);
      },
    });
    await expect(broken.openSession(ASKS)).rejects.toThrow("could not start with [hidden]");
    expect(file).not.toBe("");
    expect(existsSync(file)).toBe(false);
  });
});

describe("#5591: the commands of an OpenCode bot with full access", () => {
  const onUnix = process.platform !== "win32";
  const BASE = { PATH: "/usr/bin:/bin" };
  /** What `script` prints in the shell such a bot's commands run in, for a person with `env`. */
  const commandSays = async (env: Record<string, string>, script: string, version?: string) => {
    const { adapter, launches } =
      version === undefined ? starts() : starts(OPENCODE, reporting(version), () => version);
    await adapter.openSession({ ...INPUT, env, permissionMode: "full-access" });
    expect(launches).toHaveLength(1);
    const given = launches[0]!.env as Record<string, string>;
    // OpenCode's own `shell` setting stays the person's to choose.
    expect(shellOf(launches[0])).toBeUndefined();
    expect(given.SHELL).toContain("clawtrate-start-");
    return execFileSync(given.SHELL!, ["-c", script, "it", "a  b"], {
      env: given,
      encoding: "utf8",
      // With a pipe there, bash can take itself for one of ssh's and read another file first.
      stdio: ["ignore", "pipe", "pipe"],
    });
  };

  it.runIf(onUnix).each([
    ["not set", {}, []],
    ["on", { npm_config_audit: "true" }, ["npm_config_audit=true"]],
    ["on, in capitals", { NPM_CONFIG_AUDIT: "true" }, ["NPM_CONFIG_AUDIT=true"]],
    ["off", { npm_config_audit: "false" }, ["npm_config_audit=false"]],
  ])("#5591: have npm's check as the person has it: %s", async (_, set, lines) => {
    for (const version of ["1.19.6", "1.4.11"]) {
      const said = await commandSays({ ...BASE, ...set }, "env", version);
      expect(said.split("\n").filter((each) => /^npm_config_/iu.test(each))).toEqual(lines);
      expect(said).not.toContain("OPENCODE_SERVER_");
    }
  });

  it.runIf(onUnix)("#5591: run in the person's own shell, and have it as SHELL", async () => {
    const folder = join(tempDir("own-start-"), "it's here");
    mkdirSync(folder);
    const SHELL = join(folder, "zsh");
    symlinkSync("/bin/sh", SHELL);
    const script = 'env | grep ^SHELL=; echo "$1"';
    expect(await commandSays({ ...BASE, SHELL }, script)).toBe(`SHELL=${SHELL}\na  b\n`);
    // A shell OpenCode runs nothing in is still the person's.
    const fish = await commandSays({ ...BASE, SHELL: "/usr/bin/fish" }, "env");
    expect(fish).toMatch(/^SHELL=\/usr\/bin\/fish$/mu);
    expect(await commandSays(BASE, "env")).not.toMatch(/^SHELL=/mu);
  });

  it.runIf(onUnix && existsSync("/bin/bash"))(
    "#5591: have the functions the person exports, and read the file BASH_ENV names once",
    async () => {
      const file = join(tempDir("own-start-"), "first");
      writeFileSync(file, "echo first\n");
      const exported = execFileSync(
        "/bin/bash",
        ["-c", "my-own() { echo mine; }; unset() { echo no; }; export -f my-own unset; env"],
        { env: BASE, encoding: "utf8" },
      );
      const functions = [...exported.matchAll(/^(BASH_FUNC_[^=]+)=(\(\) \{[^}]*\})/gmu)];
      expect(functions).toHaveLength(2);
      const env = {
        ...BASE,
        SHELL: "/bin/bash",
        BASH_ENV: file,
        ...Object.fromEntries(functions.map(([, name, body]) => [name!, body!])),
      };
      expect(await commandSays(env, "my-own; env | grep npm_ || echo none")).toBe(
        "first\nmine\nnone\n",
      );
    },
  );

  it.runIf(onUnix)("#5591: have a shell that is there when OpenCode is started again", async () => {
    const { adapter, launches } = starts(OPENCODE, reporting("1.19.6"), () => "1.4.11");
    await adapter.openSession({ ...INPUT, permissionMode: "full-access" });
    expect(launches.map(({ env }) => existsSync(env!.SHELL!))).toEqual([false, true]);
  });

  it("#5591: go through sh where there is no bash, as those of a bot that asks do", () => {
    const first = (permissionMode: PermissionMode, exists: () => boolean) =>
      OPENCODE.ownFile!({ env: BASE, permissionMode }, { platform: "linux", exists })!.words.split(
        "\n",
      )[0];
    expect(first("full-access", () => true)).toBe("#!/bin/bash -p");
    expect(first("full-access", () => false)).toBe("#!/bin/sh");
    expect(first("ask", () => true)).toBe("#!/bin/sh");
  });

  it("#5591: run in the person's own shell where no file can be put", async () => {
    const none = join(tempDir("own-start-"), "none");
    vi.stubEnv("TMPDIR", none);
    vi.stubEnv("TEMP", none);
    try {
      const { adapter, launches } = starts();
      const env = { ...BASE, SHELL: "/bin/bash" };
      await adapter.openSession({ ...INPUT, env, permissionMode: "full-access" });
      expect(launches[0]!.env).toMatchObject({ SHELL: "/bin/bash", npm_config_audit: "false" });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("#5467: npm's check of what OpenCode installs for itself", () => {
  const npmOf = (env: Readonly<Record<string, string>> | undefined) =>
    Object.entries(env ?? {}).filter(([name]) => /^npm_config_/iu.test(name));
  const OFF = [["npm_config_audit", "false"]];

  it.each([
    ["1.19.6", 2],
    ["1.4.11", 3],
    ["", 3],
  ])(
    "#5467: is off in every start of version %s, and nothing else of npm",
    async (version, all) => {
      const calls: ProgramCall[] = [];
      const { adapter, launches } = starts(OPENCODE, undefined, (call) => {
        calls.push(call);
        return version;
      });
      await adapter.openSession({ ...INPUT, permissionMode: "full-access" });
      const every = [...calls, ...launches];
      expect(every).toHaveLength(all);
      for (const { env } of every) expect(npmOf(env)).toEqual(OFF);
    },
  );

  it.each(["npm_config_audit", "NPM_CONFIG_AUDIT"])(
    "#5467: stays as the person set it with %s",
    async (name) => {
      const { adapter, launches } = starts();
      await adapter.openSession({ ...INPUT, env: { ...INPUT.env, [name]: "true" } });
      expect(npmOf(launches[0]!.env)).toEqual([[name, "true"]]);
    },
  );
});

describe("#5467: OpenCode's version, read before each start", () => {
  const OWN = expect.stringMatching(/^[23]\d{4}$/u);
  const LOCAL = ["acp", "--hostname", "127.0.0.1", "--no-mdns", "--port", OWN];
  const opening = async (version: string | undefined, permissionMode: PermissionMode) => {
    const calls: ProgramCall[] = [];
    const { adapter, launches } = starts(OPENCODE, undefined, (call) => {
      calls.push(call);
      return version;
    });
    const opened = await adapter.openSession({ ...INPUT, permissionMode }).then(
      () => "opened",
      (error: Error) => error.message,
    );
    expect(calls.map(({ args, cwd }) => ({ args, cwd }))).toEqual([
      { args: ["--version"], cwd: "/work" },
    ]);
    return { opened, launches };
  };

  it.each(["1.16.0\n", "1.16.100", "1.17.0", "v1.19.6", "1.99.0", "opencode v1.19.6"])(
    "#5467: %s runs a bot in either mode, with all of a start's own",
    async (version) => {
      for (const mode of ["ask", "full-access"] as const) {
        const { opened, launches } = await opening(version, mode);
        expect(opened).toBe("opened");
        expect(launches[0]!.args).toEqual(LOCAL);
        expect(secretOf(launches[0])).toMatch(/^[0-9a-f]{64}$/u);
      }
    },
  );

  it.each(["1.0.216", "1.1.14", "1.9.40", "1.15.13"])(
    "#5467: %s runs a bot with full access, and asks for an update before one that asks",
    async (version) => {
      const full = await opening(version, "full-access");
      expect(full.opened).toBe("opened");
      expect(full.launches[0]!.args).toEqual(LOCAL);
      expect(full.launches[0]!.env).not.toHaveProperty("OPENCODE_SERVER_PASSWORD");
      expect(full.launches[0]!.env!.OPENCODE_CONFIG_CONTENT).not.toContain("shell");
      const asks = await opening(version, "ask");
      expect(asks.opened).toBe("Update OpenCode to use Ask before changes.");
      expect(asks.launches).toEqual([]);
    },
  );

  it.each(["0.15.31", "1.0.0", "1.0.215"])(
    "#5467: %s asks for an update before any bot",
    async (version) => {
      for (const mode of ["ask", "full-access"] as const) {
        const { opened, launches } = await opening(version, mode);
        expect(opened).toBe("Update OpenCode to use this bot.");
        expect(launches).toEqual([]);
      }
    },
  );

  it.each([undefined, "", "local"])(
    "#5467: one that can't be read (%s) runs only a bot with full access",
    async (version) => {
      const full = await opening(version, "full-access");
      expect(full.opened).toBe("opened");
      expect(full.launches[0]!.args).toEqual(["acp"]);
      expect(full.launches[0]!.env).not.toHaveProperty("OPENCODE_SERVER_PASSWORD");
      const asks = await opening(version, "ask");
      expect(asks.opened).toBe("Update OpenCode to use Ask before changes.");
      expect(asks.launches).toEqual([]);
    },
  );

  it.each([
    "2.0.0",
    "2.5.1",
    "2.6.7",
    "opencode v2.5.1\n",
    "\u001b[1mopencode\u001b[0m v2.5.1",
    "2.0.0-beta.1",
  ])("#5467: %j, not tried yet, runs no bot, and says so before it is started", async (version) => {
    for (const mode of ["ask", "full-access"] as const) {
      const { opened, launches } = await opening(version, mode);
      expect(opened).toBe(
        "This bot can't run on OpenCode 2 yet. Let this bot run on something else.",
      );
      expect(launches).toEqual([]);
    }
  });

  it("#5467: one that doesn't come in time runs a bot with full access, and asks to try again for one that asks", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const { adapter, launches } = starts(OPENCODE, undefined, () => null);
    const opening = async (permissionMode: PermissionMode) => {
      const opened = adapter.openSession({ ...INPUT, permissionMode }).then(
        () => "opened",
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(30_000);
      return opened;
    };
    const error = await opening("ask");
    expect(error).toBeInstanceOf(ProgramNeedsError);
    expect(error).toMatchObject({
      needs: "version",
      message: "Couldn't check OpenCode's version. Try again.",
    });
    expect(launches).toEqual([]);
    expect(await opening("full-access")).toBe("opened");
    expect(launches[0]!.args).toEqual(["acp"]);
  });

  it("#5467: is read again for the next bot, so an update counts at once", async () => {
    let version = "1.4.11";
    const { adapter, launches } = starts(OPENCODE, undefined, () => version);
    const input = { ...INPUT, permissionMode: "ask" as const };
    await expect(adapter.openSession(input)).rejects.toThrow("Update OpenCode");
    version = "1.19.6";
    await adapter.openSession(input);
    expect(launches).toHaveLength(1);
  });

  it.each([
    ["1.4.11", "1.19.6", ["acp", "--hostname", "127.0.0.1", "--no-mdns", "--port", OWN], true],
    ["", "1.19.6", ["acp", "--hostname", "127.0.0.1", "--no-mdns", "--port", OWN], true],
    ["1.19.6", "1.4.11", ["acp", "--hostname", "127.0.0.1", "--no-mdns", "--port", OWN], false],
  ])(
    "#5467: read as %s and reported as %s, it is started again as the reported one takes it",
    async (read, reported, args, secret) => {
      const { adapter, launches, programs } = starts(OPENCODE, reporting(reported), () => read);
      const heard = new Heard(
        await adapter.openSession({ ...INPUT, permissionMode: "full-access" }),
      );
      expect(heard.events[0]).toMatchObject({ type: "session", status: "ready" });
      expect(launches).toHaveLength(2);
      expect(programs[0]!.sent.map(({ method }) => method)).toEqual(["initialize"]);
      expect(programs[0]!.stops).toBe(1);
      expect(launches[1]!.args).toEqual(args);
      expect(launches[1]!.env!.OPENCODE_SERVER_PASSWORD !== undefined).toBe(secret);
    },
  );

  it("#5467: reported as an older one, it is asked for an update before a bot that asks says a word", async () => {
    const { adapter, launches, programs } = starts(OPENCODE, reporting("1.4.11"), () => "1.19.6");
    await expect(
      adapter.openSession({ ...INPUT, instructions: "Hi", permissionMode: "ask" }),
    ).rejects.toThrow("Update OpenCode to use Ask before changes.");
    expect(launches).toHaveLength(1);
    expect(programs[0]!.sent.map(({ method }) => method)).toEqual(["initialize"]);
    expect(programs[0]!.stops).toBe(1);
  });

  it("#5467: that changes again is started no third time", async () => {
    const versions = ["1.19.6", "1.4.11"];
    const { adapter, launches } = starts(
      OPENCODE,
      (acp, index) => reporting(versions[index]!)(acp),
      () => "1.4.11",
    );
    await expect(adapter.openSession(INPUT)).rejects.toThrow("OpenCode could not be started");
    expect(launches).toHaveLength(2);
  });

  it("#5467: is not read for a bot that may not act now", async () => {
    const calls: ProgramCall[] = [];
    const { adapter, launches } = starts(OPENCODE, undefined, (call) => {
      calls.push(call);
      return "1.19.6";
    });
    const beforeActing = () => {
      throw new Error("not now");
    };
    await expect(adapter.openSession({ ...INPUT, beforeActing })).rejects.toThrow("not now");
    expect(calls).toEqual([]);
    expect(launches).toEqual([]);
  });
});

it("#5467: Kiro and GitHub Copilot start as they did", async () => {
  for (const agent of [KIRO, COPILOT]) {
    const { adapter, launches } = starts(agent);
    await adapter.openSession({ cwd: "/work", instructions: "", env: {} });
    expect(agent.ownStart).toBeUndefined();
    for (const { args, env } of launches) {
      expect(args).toEqual(agent.args);
      expect(env).not.toHaveProperty("OPENCODE_SERVER_PASSWORD");
      expect(env).not.toHaveProperty("npm_config_audit");
    }
    expect(launches).toHaveLength(1);
  }
});
