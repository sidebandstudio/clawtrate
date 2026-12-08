// Where the app's engine keeps its home: an automated launch never reaches the ordinary data
// folder. The launch is resolved as the main process resolves it, and an engine is started in the
// home it gets, behind fakes of Electron's utility process.
import { ScriptedAgent } from "@clawtrate/agents";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { agentsFor, engineAgents, engineHome } from "../src/engine/mode.ts";
import { startDesktopEngine } from "../src/engine/process.ts";
import { serveEngine, type EngineStart, type ParentPort } from "../src/engine/utility.ts";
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
function inProcess() {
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
      const agents = new Map([["codex", new ScriptedAgent({ turns: [] })]]);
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
        packaged: true,
        devConnection: () => null,
        autoConnectDev: () => false,
        launchData: () => null,
        privateData: () => join(run, "private"),
      });
      const home = engineHome(launch.kind, startup.userData, () => ordinary);
      expect(home).toBe(join(run, "private", "engine"));
      const desktop = startDesktopEngine({ home, agents: "none", ...inProcess() });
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

describe("the engine's agents", () => {
  const real = () =>
    vi.fn(
      () =>
        new Map([
          ["codex", "the real codex"],
          ["claude", "the real claude"],
        ]),
    );

  it("are the person's real ones only for a person's own launch", () => {
    expect(engineAgents("production", {})).toBe("real");
    const builder = real();
    expect(agentsFor(engineAgents("production", {}), builder)).toEqual(
      new Map([
        ["codex", "the real codex"],
        ["claude", "the real claude"],
      ]),
    );
    expect(builder).toHaveBeenCalledTimes(1);
  });

  it("are none for any other launch, whose real ones are never made", () => {
    for (const kind of ["refused", "windows", "sandbox"] as const)
      for (const env of [{}, { CLAWTRATE_REAL_AGENTS: "" }, { CLAWTRATE_REAL_AGENTS: "gemini" }]) {
        expect(engineAgents(kind, env)).toBe("none");
        const builder = real();
        expect(agentsFor(engineAgents(kind, env), builder)).toEqual(new Map());
        expect(builder).not.toHaveBeenCalled();
      }
  });

  it("are only the kind CLAWTRATE_REAL_AGENTS names, for a launch that isn't a person's own", () => {
    for (const kind of ["codex", "claude"] as const) {
      const choice = engineAgents("refused", { CLAWTRATE_REAL_AGENTS: kind });
      expect(choice).toEqual({ only: kind });
      expect([...agentsFor(choice, real()).keys()]).toEqual([kind]);
    }
  });

  it("are made in the engine's process from the start's choice, and none for a start that names none", async () => {
    for (const [agents, made] of [
      ["none", false],
      [undefined, false],
      [{ only: "claude" }, true],
    ] as const) {
      const builder = real();
      const parent = new EventEmitter();
      const main = Object.assign(new EventEmitter(), {
        postMessage: (ready: unknown) => main.emit("ready", ready),
        start() {},
      });
      const given: string[][] = [];
      const closed = serveEngine(
        parent as unknown as ParentPort,
        (choice) => {
          // The scripted agent stands in for whatever the choice made: no real program starts.
          given.push([...agentsFor(choice, builder).keys()]);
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
      expect(builder).toHaveBeenCalledTimes(made ? 1 : 0);
      expect(given).toEqual([made ? ["claude"] : []]);
    }
  });
});
