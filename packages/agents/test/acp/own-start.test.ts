// Each start of OpenCode's program: what it is given of its own, and that none of it is ever shown.
// Scripted only: no program and no model runs here.

import { describe, expect, it, vi } from "vitest";
import type { PermissionMode, ProgramLaunch } from "../../src/index.ts";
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

/** Sessions of `agent`, with each launch and the scripted program it started. */
function starts(
  agent: AcpAgent = OPENCODE,
  make: (acp: ScriptedAcp, index: number) => void = () => {},
  version?: (call: ProgramCall) => string | undefined,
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
          ended: Promise.resolve({ code: stdout ? 0 : 1, stdout: stdout ?? "" }),
          stop() {},
        };
      },
    }),
  });
  return { adapter, launches, programs, clock };
}

const secretOf = (launch: ProgramLaunch | undefined) => launch!.env!.OPENCODE_SERVER_PASSWORD!;

describe("#5467: each OpenCode run", () => {
  it("#5467: gets a start of its own", async () => {
    const { adapter, launches } = starts();
    await adapter.openSession(INPUT);
    await adapter.openSession(INPUT);
    const [first, second] = launches;
    for (const { args, env } of launches) {
      expect(args).toEqual([
        "acp",
        "--hostname=127.0.0.1",
        "--no-mdns",
        expect.stringMatching(/^--port=[23]\d{4}$/u),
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

    const broken = new AcpAdapter({
      agent: OPENCODE,
      version: "1",
      start: (launch) => {
        throw new Error(`could not start with ${secretOf(launch)}`);
      },
    });
    await expect(broken.openSession(INPUT)).rejects.toThrow("could not start with [hidden]");
  });
});

describe("#5467: OpenCode's version, read before each start", () => {
  const OWN = expect.stringMatching(/^--port=[23]\d{4}$/u);
  const LOCAL = ["acp", "--hostname=127.0.0.1", "--no-mdns", OWN];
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

  it.each(["1.14.34\n", "1.14.100", "1.15.0", "v1.19.6", "2.0.0"])(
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

  it.each(["1.0.216", "1.1.14", "1.9.40", "1.14.33"])(
    "#5467: %s runs a bot with full access, and asks for an update before one that asks",
    async (version) => {
      const full = await opening(version, "full-access");
      expect(full.opened).toBe("opened");
      expect(full.launches[0]!.args).toEqual(LOCAL);
      expect(full.launches[0]!.env).not.toHaveProperty("OPENCODE_SERVER_PASSWORD");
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

  it("#5467: is read again for the next bot, so an update counts at once", async () => {
    let version = "1.4.11";
    const { adapter, launches } = starts(OPENCODE, undefined, () => version);
    const input = { ...INPUT, permissionMode: "ask" as const };
    await expect(adapter.openSession(input)).rejects.toThrow("Update OpenCode");
    version = "1.19.6";
    await adapter.openSession(input);
    expect(launches).toHaveLength(1);
  });

  const reporting = (version: string) => (acp: ScriptedAcp) =>
    acp.on("initialize", (call) =>
      call.answer({
        protocolVersion: 1,
        agentCapabilities: OPENCODE_CAPABILITIES,
        agentInfo: { name: "OpenCode", version },
        authMethods: [],
      }),
    );

  it.each([
    ["1.4.11", "1.19.6", ["acp", "--hostname=127.0.0.1", "--no-mdns", OWN], true],
    ["", "1.19.6", ["acp", "--hostname=127.0.0.1", "--no-mdns", OWN], true],
    ["1.19.6", "1.4.11", ["acp", "--hostname=127.0.0.1", "--no-mdns", OWN], false],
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
    }
    expect(launches).toHaveLength(1);
  }
});
