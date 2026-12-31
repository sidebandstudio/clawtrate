// What every install on Windows keeps to, whichever agent's (`agents/install-windows.ts`), with a
// made-up installer on a made-up computer. What Windows itself does isn't checked here.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  WINDOWS_INSTALLS,
  windowsInstallsNow,
  type WindowsAttempt,
  type WindowsInstall,
} from "../src/agents/install-windows.ts";
import { INSTALL_LIMIT_MS, INSTALL_SETTLE_MS } from "../src/agents/setup.ts";
import { ICACLS, POWERSHELL, windowsComputer } from "./windows-installs.ts";

const SETUP = "C:\\made-up\\setup.exe";

/** An installer that writes a file in its folder and is started from there. */
function madeUp() {
  const attempts: WindowsAttempt[] = [];
  const release = vi.fn<() => void>();
  const install: WindowsInstall = async (at) => {
    attempts.push(at);
    writeFileSync(join(at.folder, "setup.exe"), "made up");
    return {
      launch: { command: SETUP, args: ["install"], env: at.windows.env, cwd: at.folder },
      failed: ({ code }) => (code === 0 ? undefined : "installer-failed"),
      release,
    };
  };
  return { attempts, release, install };
}

describe("an install on Windows", () => {
  it("#2109: is off: every row there offers none, and a press starts nothing", async () => {
    expect(windowsInstallsNow()).toEqual({});
    const pc = windowsComputer({});
    await pc.work.lookAll();
    expect([pc.row("claude").canInstall, pc.row("codex").canInstall]).toEqual([false, false]);
    expect(await pc.install("claude")).toEqual({ result: "failed", reason: "not-supported" });
    expect(pc.started).toEqual([]);
    expect(Object.keys(WINDOWS_INSTALLS)).toEqual(["claude", "codex"]);
  });

  it("#2109: runs the agent's installer from a new folder closed to everyone but the person, with a small fixed environment, and the folder goes", async () => {
    const { install, attempts, release } = madeUp();
    const pc = windowsComputer({ installs: { claude: install } });
    await pc.work.lookAll();
    expect([pc.row("claude").canInstall, pc.row("codex").canInstall]).toEqual([true, false]);
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    const { folder } = attempts[0]!;
    expect(dirname(folder)).toBe(join(pc.cwd, "installs"));
    // Closed before anything was put in it.
    expect(pc.started.map(({ launch }) => launch.command)).toEqual([ICACLS, SETUP]);
    expect(pc.started[0]!.launch.args).toEqual([
      ...[folder, "/inheritance:r", "/grant:r", "*S-1-3-4:(OI)(CI)F", "*S-1-5-18:(OI)(CI)RX", "/q"],
    ]);
    for (const { launch } of pc.started) {
      expect(launch.env).not.toHaveProperty("ENGINE_MARKER");
      expect(launch.env).toMatchObject({ USERPROFILE: "C:\\Users\\Ada", OS: "Windows_NT" });
    }
    expect(release).toHaveBeenCalled();
    expect(pc.row("claude")).toMatchObject({ installing: true, installStep: "place" });
    pc.there.add("claude");
    setup.exit(0);
    expect(await answer).toEqual({ result: "installed" });
    expect(pc.row("claude")).toMatchObject({ installing: false, state: "not-signed-in" });
    expect(pc.left()).toEqual([]);
  });

  it.each([
    ["the installer fails", "installer-failed", 1],
    ["the program isn't there after a good end", "still-not-found", 0],
  ] as const)("#2109: says so when %s, and leaves nothing", async (_, reason, code) => {
    const pc = windowsComputer({ installs: { claude: madeUp().install } });
    const answer = pc.install("claude");
    (await pc.begun(SETUP)).exit(code);
    if (code === 0)
      await vi.waitFor(async () => {
        pc.clock.advance(INSTALL_SETTLE_MS);
        expect(await Promise.race([answer, undefined])).toBeDefined();
      });
    expect(await answer).toEqual({ result: "failed", reason });
    expect(pc.left()).toEqual([]);
  });

  it("#2109: the agent's own reason not to start is the answer, and nothing starts", async () => {
    const pc = windowsComputer({ installs: { claude: async () => "not-genuine" } });
    expect(await pc.install("claude")).toEqual({ result: "failed", reason: "not-genuine" });
    expect(pc.started.map(({ launch }) => launch.command)).toEqual([ICACLS]);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: a folder Windows can't close to others gets nothing, and nothing starts", async () => {
    const { install, attempts } = madeUp();
    const pc = windowsComputer({ installs: { claude: install } });
    pc.computer.closes = 5;
    expect(await pc.install("claude")).toEqual({ result: "failed", reason: "cannot-start" });
    expect(attempts).toEqual([]);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: an installer that takes too long is ended", async () => {
    const pc = windowsComputer({ installs: { claude: madeUp().install } });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.clock.advance(INSTALL_LIMIT_MS);
    expect(await answer).toEqual({ result: "failed", reason: "too-long" });
    expect(setup.ended).toBe(1);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: the engine's close ends the installer and waits until its folder is gone", async () => {
    const pc = windowsComputer({ installs: { claude: madeUp().install } });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    await pc.work.close();
    expect(setup.ended).toBe(1);
    expect(pc.left()).toEqual([]);
    expect(await answer).toEqual({ refused: "The engine is closing." });
  });

  it("#5944: nothing starts once the engine is closing, whatever the install was at", async () => {
    // Its folder is made and not yet closed; closed and the installer being fetched; fetched.
    const early = windowsComputer({ installs: { claude: madeUp().install } });
    void early.install("claude");
    await vi.waitFor(() => expect(early.left()).toHaveLength(1));
    const before = early.started.length;
    await early.work.close();
    expect(early.started.slice(before)).toEqual([]);
    expect(early.left()).toEqual([]);

    const fetched = Promise.withResolvers<void>();
    const threw = vi.fn<(error: unknown) => void>();
    const { install } = madeUp();
    const pc = windowsComputer({
      installs: {
        async claude(at) {
          at.closing.addEventListener("abort", () => fetched.resolve());
          await fetched.promise;
          try {
            at.help({ command: POWERSHELL, args: [], env: {}, cwd: at.folder });
          } catch (error) {
            threw(error);
          }
          return install(at);
        },
      },
    });
    void pc.install("claude");
    await pc.begun(ICACLS);
    await pc.work.close();
    expect(threw).toHaveBeenCalled();
    expect(pc.started.map(({ launch }) => launch.command)).toEqual([ICACLS]);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: a bot's run stopped before the start starts nothing", async () => {
    const goes = Promise.withResolvers<void>();
    const { install } = madeUp();
    const pc = windowsComputer({
      installs: { claude: async (at) => (await goes.promise, install(at)) },
    });
    const stop = new AbortController();
    const began = vi.fn<() => void>();
    const answer = pc.work.installUnlessStopped("claude", stop.signal, began);
    await pc.begun(ICACLS);
    stop.abort();
    goes.resolve();
    expect(await answer).toEqual({ value: { result: "failed", reason: "cannot-start" } });
    expect(began).not.toHaveBeenCalled();
    expect(pc.started).toHaveLength(1);
  });

  it("#2109: one at a time for the person, also with another copy of Clawtrate; one that was cut off holds up nothing, and what it left goes", async () => {
    const pc = windowsComputer({ installs: { claude: madeUp().install, codex: madeUp().install } });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    const cwd = tempDir("engine-home-");
    const old = join(cwd, "installs", "attempt-claude-abc123");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "setup.exe"), "cut off");
    const other = windowsComputer({
      ...{ cwd, home: pc.home, installs: { claude: madeUp().install } },
    });
    expect(await other.install("claude")).toEqual({ result: "failed", reason: "busy" });
    // It could be the running one's, as far as this engine knows.
    expect(existsSync(old)).toBe(true);
    pc.there.add("claude");
    setup.exit(0);
    await answer;
    const next = windowsComputer({
      ...{ cwd, home: pc.home, installs: { claude: madeUp().install } },
    });
    await vi.waitFor(() => expect(existsSync(old)).toBe(false));
    const again = next.install("claude");
    const setupAgain = await next.begun(SETUP);
    next.there.add("claude");
    setupAgain.exit(0);
    expect(await again).toEqual({ result: "installed" });
  });

  it("#2109: a program that is there is never installed again, also one that came meanwhile", async () => {
    const { install } = madeUp();
    const pc = windowsComputer({
      installs: { claude: (at) => (pc.there.add("claude"), install(at)) },
    });
    expect(await pc.install("claude")).toEqual({ result: "already" });
    expect(await pc.install("claude")).toEqual({ result: "already" });
    expect(pc.started.map(({ launch }) => launch.command)).toEqual([ICACLS]);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: is offered only where Windows' own programs can be run", async () => {
    for (const program of [POWERSHELL, ICACLS]) {
      const pc = windowsComputer({ installs: { claude: madeUp().install }, without: [program] });
      await pc.work.lookAll();
      expect(pc.row("claude").canInstall).toBe(false);
    }
  });

  it("#2109: a bot's install asks the person first there", () => {
    expect(windowsComputer({}).work.asksToInstall).toBe(true);
  });
});
