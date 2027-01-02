// Where the app's engine keeps its home: an automated launch never reaches the ordinary data
// folder. The launch is resolved as the main process resolves it, and an engine is started in the
// home it gets, behind fakes of Electron's utility process.
import { ScriptedAgent } from "@clawtrate/agents";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  agentsFor,
  backgroundEngineHome,
  engineAgents,
  engineHome,
  engineReachesHome,
} from "../src/engine/mode.ts";
import { startDesktopEngine, startEngineProcess } from "../src/engine/process.ts";
import {
  fromThisComputer,
  serveEngine,
  type EngineStart,
  type ParentPort,
} from "../src/engine/utility.ts";
import { resolveSetupLaunch } from "../src/setup/sandbox.ts";
import { desktopStartup } from "../src/setup/startup.ts";

/** An automated launch, as the main process resolves one, with no sandbox given. */
const automated = (platform: NodeJS.Platform) =>
  resolveSetupLaunch({
    packaged: true,
    env: { CLAWTRATE_AUTOMATED: "1" },
    switches: () => false,
    switchValue: () => "",
    context: { platform, home: "/nowhere", uid: null },
  });

/** The engine's process run in this one, on the channel the main process hands it. */
function inProcess(agent = new ScriptedAgent({ turns: [] })) {
  const port = () => {
    const ends = [new EventEmitter(), new EventEmitter()] as const;
    const end = (self: EventEmitter, other: EventEmitter) =>
      Object.assign(self, {
        postMessage: (data: unknown) => queueMicrotask(() => other.emit("message", { data })),
        start() {},
        close: () => other.emit("close"),
      });
    return { port1: end(ends[0], ends[1]), port2: end(ends[1], ends[0]) };
  };
  return {
    channel: port,
    fork: () => {
      const parent = new EventEmitter();
      const child = Object.assign(new EventEmitter(), {
        postMessage: (message: EngineStart, ports: unknown[]) =>
          parent.emit("message", { data: message, ports }),
        kill: () => true,
      });
      const agents = new Map([["codex", agent]]);
      void serveEngine(
        parent as unknown as ParentPort,
        () => agents,
        () => ({}),
      ).then(
        () => child.emit("exit", 0),
        () => child.emit("exit", 1),
      );
      return child;
    },
  };
}

describe("the engine's home", () => {
  it("is a person's app's data folder only for a person's own launch", () => {
    const ordinary = vi.fn(() => "/var/person/ordinary");
    expect(engineHome("production", null, ordinary)).toBe(join(ordinary(), "engine"));
    ordinary.mockClear();
    for (const kind of ["refused", "windows", "sandbox"] as const) {
      expect(engineHome(kind, "/run/own", ordinary)).toBe(join("/run/own", "engine"));
      // An automated launch without a folder of its own is refused, never given the ordinary one.
      expect(() => engineHome(kind, null, ordinary)).toThrow(
        "An automated launch runs its engine only in a data folder of its own.",
      );
    }
    expect(ordinary).not.toHaveBeenCalled();
  });

  it.each(["linux", "darwin", "win32"] as const)(
    "of an automated %s launch is made inside the folder its start chose, and nowhere else",
    async (platform) => {
      const run = tempDir("engine-home-");
      const ordinary = join(run, "ordinary");
      const launch = automated(platform);
      expect(launch.kind).not.toBe("production");
      // No folder named by the launch: a fresh private one of the run's.
      const startup = desktopStartup(launch, {
        launchData: () => null,
        privateData: () => join(run, "private"),
      });
      const home = engineHome(launch.kind, startup.userData, () => ordinary);
      expect(home).toBe(join(run, "private", "engine"));
      const desktop = startDesktopEngine({
        home,
        agents: "scripted",
        version: "0.2.0",
        ...inProcess(),
      });
      try {
        await desktop.started;
      } finally {
        await desktop.stop();
      }
      expect(existsSync(home)).toBe(true);
      expect(existsSync(ordinary)).toBe(false);
      expect(readdirSync(run)).toEqual(["private"]);
    },
  );
});

describe("the background engine's folder the app looks in", () => {
  it("is in the person's home only for a person's own launch", () => {
    const person = vi.fn(() => "/the-person");
    expect(backgroundEngineHome("production", null, person)).toBe(
      join("/the-person", ".clawtrate-engine"),
    );
    person.mockClear();
    for (const kind of ["refused", "windows", "sandbox"] as const) {
      expect(backgroundEngineHome(kind, "/run/own", person)).toBe(
        join("/run/own", "background-engine"),
      );
      expect(() => backgroundEngineHome(kind, null, person)).toThrow(
        "An automated launch looks for an engine only in a data folder of its own.",
      );
    }
    expect(person).not.toHaveBeenCalled();
  });
});

describe("the engine's agents", () => {
  const builders = () => ({
    real: vi.fn(
      () =>
        new Map([
          ["codex", "the real codex"],
          ["claude", "the real claude"],
        ]),
    ),
    scripted: vi.fn(
      () =>
        new Map([
          ["codex", "scripted"],
          ["claude", "scripted"],
        ]),
    ),
  });

  it("are the person's real ones, and never the scripted one, only for a person's own launch", () => {
    for (const env of [{}, { CLAWTRATE_REAL_AGENTS: "claude" }]) {
      expect(engineAgents("production", env)).toBe("real");
      const { real, scripted } = builders();
      expect(agentsFor(engineAgents("production", env), real, scripted)).toEqual(
        new Map([
          ["codex", "the real codex"],
          ["claude", "the real claude"],
        ]),
      );
      expect(scripted).not.toHaveBeenCalled();
    }
  });

  it("are the scripted one for any other launch, whose real ones are never made", () => {
    for (const kind of ["refused", "windows", "sandbox"] as const)
      for (const env of [{}, { CLAWTRATE_REAL_AGENTS: "" }, { CLAWTRATE_REAL_AGENTS: "gemini" }]) {
        expect(engineAgents(kind, env)).toBe("scripted");
        const { real, scripted } = builders();
        expect(agentsFor(engineAgents(kind, env), real, scripted)).toEqual(
          new Map([
            ["codex", "scripted"],
            ["claude", "scripted"],
          ]),
        );
        expect(real).not.toHaveBeenCalled();
      }
  });

  it("swap in only the real kind CLAWTRATE_REAL_AGENTS names, for a launch that isn't a person's own", () => {
    const { real, scripted } = builders();
    const choice = engineAgents("refused", { CLAWTRATE_REAL_AGENTS: "claude" });
    expect(choice).toEqual({ only: "claude" });
    expect(agentsFor(choice, real, scripted)).toEqual(
      new Map([
        ["codex", "scripted"],
        ["claude", "the real claude"],
      ]),
    );
  });

  it("are made in the engine's process from the start's choice, the real ones only when it says so", async () => {
    for (const [agents, made] of [
      ["scripted", false],
      [undefined, false],
      ["anything else", false],
      [{ only: "claude" }, true],
    ] as const) {
      const { real, scripted } = builders();
      const parent = new EventEmitter();
      const main = Object.assign(new EventEmitter(), {
        postMessage: (ready: unknown) => main.emit("ready", ready),
        start() {},
      });
      const closed = serveEngine(
        parent as unknown as ParentPort,
        (choice) => {
          agentsFor(choice, real, scripted);
          // The scripted agent stands in for whatever the choice made: no real program starts.
          return new Map([["codex", new ScriptedAgent({ turns: [] })]]);
        },
        () => ({}),
      );
      const start = {
        home: join(tempDir("engine-home-"), "home"),
        secret: "s".repeat(16) + "0123456789abcdefghijklmnop",
        ...(agents === undefined ? {} : { agents }),
      };
      parent.emit("message", { data: start, ports: [main] });
      await new Promise((resolve) => main.once("ready", resolve));
      main.emit("close");
      await closed;
      expect(real).toHaveBeenCalledTimes(made ? 1 : 0);
      expect(scripted).toHaveBeenCalledTimes(1);
    }
  });
});

describe("what the engine gets of the person's computer", () => {
  const computer = { host: "a-host", os: "macOS (Darwin 25.0.0)", arch: "arm64" };
  const fakes = () => ({
    // Stands in for the part of the real options that names the person's home folder.
    realEngineOptions: vi.fn(() => ({
      agents: new Map(),
      env: {},
      importFrom: { home: "/the-person", env: {} },
      computer,
      trash: { platform: "darwin" as const, home: "/the-person", env: {} },
    })),
    setUpStarter: vi.fn(() => vi.fn()),
    // Stands in for the builder of the starter that runs the person's tunnel program.
    tailscaleStarter: vi.fn(() => ({ run: vi.fn() })),
    thisComputer: vi.fn(() => computer),
    // Stands in for the local network's set-up: nothing listens until the person turns it on.
    realLan: vi.fn(() => ({ bonjour: {} as never })),
  });
  /** The environment the engine's programs get, the login shell's PATH in it. */
  const programs = { PATH: "/login/bin:/usr/bin" };

  it("is what the computer is, and nothing of the person's home, for a launch that isn't a person's own", () => {
    for (const kind of ["refused", "windows", "sandbox"] as const)
      for (const env of [
        {},
        { CLAWTRATE_REAL_AGENTS: "claude" },
        { CLAWTRATE_REAL_AGENTS: "codex" },
      ]) {
        const real = fakes();
        const given = fromThisComputer(engineReachesHome(kind), env, programs, real, "darwin");
        expect(given).toEqual({ computer });
        expect(given).not.toHaveProperty("importFrom");
        expect(given).not.toHaveProperty("trash");
        expect(given).not.toHaveProperty("setUp");
        expect(given).not.toHaveProperty("tunnel");
        expect(given).not.toHaveProperty("lan");
        expect(given).not.toHaveProperty("workHome");
        expect(real.realEngineOptions).not.toHaveBeenCalled();
        expect(real.setUpStarter).not.toHaveBeenCalled();
        expect(real.tailscaleStarter).not.toHaveBeenCalled();
        expect(real.realLan).not.toHaveBeenCalled();
      }
  });

  it("#4187: gives the build's channel service to a person's own launch, and to no other", () => {
    const chat = { origin: "https://chat.example.com" };
    for (const [kind, given] of [
      ["production", { chat }],
      ["sandbox", {}],
    ] as const) {
      const real = fakes();
      const plain = real.realEngineOptions();
      real.realEngineOptions.mockImplementation(() => ({ ...plain, chat }));
      const from = fromThisComputer(engineReachesHome(kind), {}, programs, real, "darwin");
      expect({ ...("chat" in from && { chat: from.chat }) }).toEqual(given);
    }
  });

  it("#7319: only a person's own launch looks whether its engine was copied from another Mac", () => {
    const serial = async () => "a-serial-number";
    for (const [kind, given] of [
      ["production", { serial }],
      ["sandbox", {}],
      ["refused", {}],
    ] as const) {
      const real = fakes();
      const plain = real.realEngineOptions();
      real.realEngineOptions.mockImplementation(() => ({ ...plain, serial }));
      const from = fromThisComputer(engineReachesHome(kind), {}, programs, real, "darwin");
      expect({ ...("serial" in from && { serial: from.serial }) }, kind).toEqual(given);
    }
  });

  it("#6292: gives the build's sender of notifications to a person's own launch, and to no other", () => {
    const pushUrl = "https://push.example/notify";
    for (const [kind, given] of [
      ["production", { pushUrl }],
      ["sandbox", {}],
      ["windows", {}],
      ["refused", {}],
    ] as const) {
      const real = fakes();
      const plain = real.realEngineOptions();
      real.realEngineOptions.mockImplementation(() => ({ ...plain, pushUrl }));
      const env = { CLAWTRATE_ENGINE_PUSH_URL: pushUrl };
      for (const platform of ["darwin", "win32"] as const) {
        const from = fromThisComputer(engineReachesHome(kind), env, programs, real, platform);
        expect(
          { ...("pushUrl" in from && { pushUrl: from.pushUrl }) },
          `${kind} on ${platform}`,
        ).toEqual(given);
      }
    }
  });

  it("is the person's home to import from, installs and sign-ins there, their tunnel program, their work home and the local network, for a person's own launch", () => {
    const real = fakes();
    const env = { HOME: "/the-person" };
    const given = fromThisComputer(engineReachesHome("production"), env, programs, real, "darwin");
    expect(real.realEngineOptions).toHaveBeenCalledWith(env);
    expect(real.tailscaleStarter.mock.calls).toEqual([[programs]]);
    expect(real.realLan.mock.calls).toEqual([["darwin"]]);
    expect(given).toEqual({
      computer,
      importFrom: { home: "/the-person", env: {} },
      trash: { platform: "darwin", home: "/the-person", env: {} },
      setUp: { home: "/the-person", start: real.setUpStarter.mock.results[0]!.value },
      tunnel: real.tailscaleStarter.mock.results[0]!.value,
      workHome: "/the-person/.clawtrate-work",
      lan: real.realLan.mock.results[0]!.value,
    });
  });

  it("gives Windows no local network, which the engine can't listen on there, and no work home", () => {
    const real = fakes();
    const given = fromThisComputer(engineReachesHome("production"), {}, programs, real, "win32");
    expect(given).not.toHaveProperty("lan");
    expect(given).not.toHaveProperty("workHome");
    expect(real.realLan).not.toHaveBeenCalled();
  });

  it("reaches the person's home in the engine's process only when the start says so", async () => {
    for (const [reachesHome, reaches] of [
      [true, true],
      [false, false],
      [undefined, false],
      ["yes", false],
    ] as const) {
      const machine = vi.fn(() => ({ computer }));
      const parent = new EventEmitter();
      const main = Object.assign(new EventEmitter(), {
        postMessage: (ready: unknown) => main.emit("ready", ready),
        start() {},
      });
      const closed = serveEngine(
        parent as unknown as ParentPort,
        () => new Map([["codex", new ScriptedAgent({ turns: [] })]]),
        () => programs,
        machine,
      );
      const start = {
        home: join(tempDir("engine-home-"), "home"),
        secret: "s".repeat(16) + "0123456789abcdefghijklmnop",
        ...(reachesHome === undefined ? {} : { reachesHome }),
      };
      parent.emit("message", { data: start, ports: [main] });
      await new Promise((resolve) => main.once("ready", resolve));
      main.emit("close");
      await closed;
      expect(machine.mock.calls).toEqual([[reaches, programs, start.home]]);
    }
  });

  it("is sent from the main process as the launch decided", async () => {
    for (const reachesHome of [undefined, false, true]) {
      const sent: EngineStart[] = [];
      const child = Object.assign(new EventEmitter(), {
        postMessage: (message: EngineStart) => sent.push(message),
        kill: () => true,
      });
      const engine = startEngineProcess({
        home: "/data/engine",
        agents: "scripted",
        ...(reachesHome === undefined ? {} : { reachesHome }),
        fork: () => child,
        channel: () => ({
          // A stop on it ends the process at once.
          port1: Object.assign(new EventEmitter(), {
            postMessage: () => child.emit("exit"),
            start() {},
            close() {},
          }),
          port2: {},
        }),
        listening() {},
        down() {},
      });
      const ready = expect(engine.ready).rejects.toThrow();
      expect(sent.map((start) => start.reachesHome)).toEqual([reachesHome === true]);
      await engine.stop();
      await ready;
    }
  });

  it("#9607: hands on this Mac's folders from the main process only where it reaches the person's home", async () => {
    for (const reachesHome of [true, false]) {
      const told: string[] = [];
      const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi!"] }]] });
      const open = agent.openSession.bind(agent);
      agent.openSession = (input) => {
        told.push(input?.instructions ?? "");
        return open(input);
      };
      const desktop = startDesktopEngine({
        ...{ home: join(tempDir("engine-home-"), "home"), agents: "scripted", version: "0.2.0" },
        personFolders: { desktop: "/p/Desktop", documents: "/p/Docs", downloads: "/p/Loads" },
        ...{ reachesHome, ...inProcess(agent) },
      });
      try {
        const runtime = await desktop.started;
        const session = runtime.session({});
        const { gatewayId, target } = runtime.client.state.connection;
        const { botId } = await session.apply({
          ...{ type: "createBot", name: "Ada", avatar: null, account: null, provider: "codex" },
          ...{ model: "", effort: null, job: "", stamp: { gatewayId, target } },
        });
        await session.apply({ type: "createTask", botId, text: "Hello", label: null });
        await vi.waitFor(() => expect(told).not.toEqual([]));
        session.dispose();
      } finally {
        await desktop.stop();
      }
      // A bot is told of the tool only where it has it.
      expect(told[0]!.includes("check_folder")).toBe(reachesHome);
    }
  });
});
