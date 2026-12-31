// What every install on Windows keeps to, whichever agent's (`agents/install-windows.ts`), with a
// made-up installer on a made-up computer. What Windows itself does is in
// install-windows.windows.test.ts.
import type * as fsModule from "node:fs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { INSTALL_WORDS } from "../src/agents/install-line.ts";
import {
  CLOSE_FOLDER_MS,
  END_MS,
  isPlainPath,
  PREPARE_LIMIT_MS,
  REMOVE_AGAIN_MS,
  WINDOWS_INSTALLS,
  windowsInstallsNow,
  windowsPlaces,
  type WindowsAttempt,
  type WindowsInstall,
} from "../src/agents/install-windows.ts";
import { INSTALL_LIMIT_MS, INSTALL_SETTLE_MS, spawnSetUpProgram } from "../src/agents/setup.ts";
import { ICACLS, POWERSHELL, windowsComputer } from "./windows-installs.ts";

const SETUP = "setup.exe";
/** A file that Windows holds, and how often its removal was tried. */
const held = vi.hoisted(() => ({ path: "", tries: 0 }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof fsModule>();
  return {
    ...fs,
    unlinkSync(path: string) {
      if (path !== held.path) return fs.unlinkSync(path);
      held.tries += 1;
      throw Object.assign(new Error("made up"), { code: "EBUSY" });
    },
  };
});
const CLOSING = { refused: "The engine is closing." };
const failed = (reason: string) => ({ result: "failed", reason });

/** An installer that puts a file in its folder and is started from there, once `first` is done. */
function madeUp(first: (at: WindowsAttempt) => Promise<void> | void = () => {}) {
  const attempts: WindowsAttempt[] = [];
  const release = vi.fn<() => void>();
  const install: WindowsInstall = {
    files: [SETUP],
    async prepare(at) {
      attempts.push(at);
      writeFileSync(join(at.folder, SETUP), "made up");
      await first(at);
      return {
        launch: { command: join(at.folder, SETUP), args: ["install"] },
        failed: ({ code }) => (code === 0 ? undefined : "installer-failed"),
        release,
      };
    },
  };
  return { attempts, release, install, installs: { claude: install } };
}

const names = (pc: ReturnType<typeof windowsComputer>) =>
  pc.started.map(({ launch }) => basename(launch.command.replaceAll("\\", "/")));

/** What an engine that crashed during an install of `installs` left, and the folder it made. */
async function crashed(made = madeUp()) {
  const pc = windowsComputer({ installs: made.installs });
  pc.computer.ends = false;
  void pc.install("claude");
  await pc.begun(SETUP);
  // As if it had crashed: its lock is let go of, and nothing of it is removed.
  const { folder } = made.attempts[0]!;
  const old = `${folder}.kept`;
  const record = readFileSync(`${folder}.json`);
  renameSync(folder, old);
  pc.started.at(-1)!.exit(1);
  await vi.waitFor(() => expect(existsSync(`${folder}.json`)).toBe(false));
  renameSync(old, folder);
  writeFileSync(`${folder}.json`, record);
  const claude: WindowsInstall = { files: [SETUP], prepare: async () => "not-genuine" };
  const next = () => windowsComputer({ cwd: pc.cwd, home: pc.home, installs: { claude } });
  return { folder, root: dirname(folder), next };
}

describe("an install on Windows", () => {
  it("#2109: is off: every row there offers none, a press starts nothing, and nothing is looked for or touched", async () => {
    expect(windowsInstallsNow()).toEqual({});
    const { folder } = await crashed();
    const home = dirname(dirname(dirname(folder)));
    const pc = windowsComputer({ home, cwd: dirname(dirname(folder)) });
    await pc.work.lookAll();
    expect([pc.row("claude").canInstall, pc.row("codex").canInstall]).toEqual([false, false]);
    expect(await pc.install("claude")).toEqual(failed("not-supported"));
    expect(pc.started).toEqual([]);
    expect(pc.computer.asked).toEqual([]);
    expect(existsSync(join(folder, SETUP))).toBe(true);
    expect(Object.keys(WINDOWS_INSTALLS)).toEqual(["claude", "codex"]);
  });

  it("#2109: runs the agent's installer from a new folder closed to everyone but the person, and the folder goes", async () => {
    const { installs, attempts, release } = madeUp((at) => {
      at.help({ command: POWERSHELL, args: ["help"] });
      at.talk({ command: POWERSHELL, args: ["talk"] }, () => undefined);
    });
    const pc = windowsComputer({ installs });
    await pc.work.lookAll();
    expect([pc.row("claude").canInstall, pc.row("codex").canInstall]).toEqual([true, false]);
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    const { folder, windows } = attempts[0]!;
    expect(dirname(folder)).toBe(join(pc.cwd, "installs"));
    // Closed before anything was put in it.
    expect(names(pc)).toEqual(["icacls.exe", "powershell.exe", "powershell.exe", SETUP]);
    expect(pc.started[0]!.launch.args).toEqual([
      ...[folder, "/inheritance:r", "/grant:r", "*S-1-3-4:(OI)(CI)F", "*S-1-5-18:(OI)(CI)RX", "/q"],
    ]);
    // Each start has exactly the fixed environment.
    for (const { launch } of pc.started) expect(launch.env).toEqual(windows.env);
    expect(pc.started.map(({ launch }) => launch.cwd)).toEqual([
      ...[dirname(folder), folder, folder, pc.home],
    ]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(pc.row("claude")).toMatchObject({ installing: true, installStep: "place" });
    pc.there.add("claude");
    setup.exit(0);
    expect(await answer).toEqual({ result: "installed" });
    expect(pc.row("claude")).toMatchObject({ installing: false, state: "not-signed-in" });
    expect(release).toHaveBeenCalledTimes(1);
    expect(pc.started.map(({ ended }) => ended)).toEqual([0, 1, 1, 0]);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: a program it starts gets the fixed environment and nothing of the engine's, as Node starts it", async () => {
    const out = join(tempDir("environment-"), "env.json");
    vi.stubEnv("NODE_V8_COVERAGE", join(dirname(out), "coverage"));
    vi.stubEnv("ENGINE_MARKER", "from-the-engine");
    onTestFinished(() => void vi.unstubAllEnvs());
    const profile = { USERPROFILE: "C:\\Users\\Ada" };
    const at = { home: "/made-up", root: "/made-up/installs" };
    const yes = () => true;
    const { env } = windowsPlaces(profile, at, yes, yes, "x64")!;
    const code = `fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env))`;
    const child = spawnSetUpProgram({
      ...{ command: process.execPath, args: ["-e", code], env, cwd: dirname(out) },
    });
    expect((await child.exited).code).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(env);
    expect(env).toMatchObject({ NODE_V8_COVERAGE: "", USERNAME: "", ...profile });
  });

  it("#2109: starts nothing but the install's own files and Windows' PowerShell", async () => {
    const { install } = madeUp();
    for (const command of ["C:\\elsewhere\\setup.exe", ICACLS]) {
      const pc = windowsComputer({
        installs: {
          claude: {
            ...install,
            prepare: async () => ({ launch: { command, args: [] }, failed: () => undefined }),
          },
        },
      });
      expect(await pc.install("claude")).toEqual(failed("cannot-start"));
      expect(names(pc)).toEqual(["icacls.exe"]);
    }
  });

  it.each([
    ["the installer fails", "installer-failed", 1],
    ["the program isn't there after a good end", "still-not-found", 0],
  ] as const)("#2109: says so when %s, and leaves nothing", async (_, reason, code) => {
    const pc = windowsComputer({ installs: madeUp().installs });
    const answer = pc.install("claude");
    (await pc.begun(SETUP)).exit(code);
    if (code === 0)
      await vi.waitFor(async () => {
        pc.clock.advance(INSTALL_SETTLE_MS);
        expect(await Promise.race([answer, undefined])).toBeDefined();
      });
    expect(await answer).toEqual(failed(reason));
    expect(pc.left()).toEqual([]);
  });

  it.each([
    [
      "not-genuine",
      "Clawtrate couldn't confirm that the download is really Codex, so it didn't run it.",
    ],
    [
      "path-unreadable",
      "Clawtrate couldn't read your PATH on this PC, so it didn't install Codex.",
    ],
  ] as const)(
    "#2109: the agent's own reason %s is the answer, and nothing starts",
    async (reason, words) => {
      const pc = windowsComputer({
        installs: { claude: { files: [], prepare: async () => reason } },
      });
      expect(await pc.install("claude")).toEqual(failed(reason));
      expect(INSTALL_WORDS.failed[reason]("Codex")).toBe(words);
      expect(names(pc)).toEqual(["icacls.exe"]);
      expect(pc.left()).toEqual([]);
    },
  );

  it("#2109: a folder Windows can't close to others gets nothing, and nothing starts", async () => {
    const { installs, attempts } = madeUp();
    const pc = windowsComputer({ installs });
    pc.computer.closes = 5;
    expect(await pc.install("claude")).toEqual(failed("cannot-start"));
    expect(attempts).toEqual([]);
    expect(pc.left()).toEqual([]);
  });

  it.each(["installs", "AppData", join("AppData", "Local", "Clawtrate")])(
    "#2109: a link at %s on the way is refused, and nothing is put where it leads",
    async (link) => {
      const elsewhere = tempDir("elsewhere-");
      const pc = windowsComputer({ installs: madeUp().installs });
      const path = link === "installs" ? join(pc.cwd, link) : join(pc.home, link);
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync(elsewhere, path, "dir");
      const answer = pc.install("claude");
      expect(await Promise.race([answer, pc.begun(SETUP)])).toEqual(failed("cannot-start"));
      expect(pc.started).toEqual([]);
      expect(readdirSync(elsewhere)).toEqual([]);
    },
  );

  it.each(["as Windows closed it", "as the installer was made ready"])(
    "#2109: a folder that another took the place of %s is not used, and neither is removed",
    async (when) => {
      let folder = "";
      const swap = () => {
        renameSync(folder, `${folder}.moved`);
        mkdirSync(folder);
        writeFileSync(join(folder, SETUP), "somebody else's");
      };
      const { installs } = madeUp((at) => {
        folder = at.folder;
        swap();
      });
      const pc = windowsComputer({ installs });
      if (when === "as Windows closed it") pc.computer.closes = undefined;
      const answer = pc.install("claude");
      if (when === "as Windows closed it") {
        const closes = await pc.begun(ICACLS);
        folder = closes.launch.args![0]!;
        swap();
        closes.exit(0);
      }
      // Its installer's start would show here, and is none.
      expect(await Promise.race([answer, pc.begun(SETUP)])).toEqual(failed("cannot-start"));
      expect(names(pc)).toEqual(["icacls.exe"]);
      expect(readFileSync(join(folder, SETUP), "utf8")).toBe("somebody else's");
      expect(existsSync(`${folder}.moved`)).toBe(true);
    },
  );

  it("#2109: what an engine that crashed left goes at the next start, and only that", async () => {
    const { folder, root, next } = await crashed();
    // Named as an attempt's, with an installer's file in it, and no engine made it.
    const own = join(root, "attempt-claude-a1B2C3");
    mkdirSync(own);
    writeFileSync(join(own, SETUP), "the person's");
    next();
    await vi.waitFor(() => expect(readdirSync(root)).toEqual([basename(own)]));
    expect(existsSync(folder)).toBe(false);
    expect(readdirSync(own)).toEqual([SETUP]);
  });

  it.each(["another file in it", "another folder in its place", "a link to its parent folder"])(
    "#2109: with %s, what was left is not removed",
    async (what) => {
      const { folder, root, next } = await crashed();
      let kept = join(folder, "photos", "keep.txt");
      if (what === "another folder in its place") {
        renameSync(folder, `${folder}.moved`);
        kept = join(folder, SETUP);
      }
      mkdirSync(dirname(kept), { recursive: true });
      writeFileSync(kept, "the person's");
      if (what === "a link to its parent folder") {
        const moved = join(tempDir("moved-"), "installs");
        renameSync(root, moved);
        symlinkSync(moved, root, "dir");
      }
      const pc = next();
      // The sweep is over once an install goes on.
      expect(await pc.install("claude")).toMatchObject({ result: "failed" });
      expect(readFileSync(kept, "utf8")).toBe("the person's");
    },
  );

  it("#2109: a file that Windows still holds is tried again, and no longer than two seconds", async () => {
    const { installs, attempts } = madeUp();
    const pc = windowsComputer({ installs });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    const { folder } = attempts[0]!;
    held.path = join(folder, SETUP);
    onTestFinished(() => void (held.path = ""));
    setup.exit(1);
    for (let tries = 1; tries < 10; tries += 1) {
      await vi.waitFor(() => expect(held.tries).toBe(tries), { interval: 1 });
      pc.clock.advance(REMOVE_AGAIN_MS);
    }
    expect(await answer).toEqual(failed("installer-failed"));
    // It stays, with what says which folder it is: the next start tries again.
    expect(pc.left()).toEqual([basename(folder), `${basename(folder)}.json`]);
  });

  it("#2109: an installer that takes too long is ended", async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.clock.advance(INSTALL_LIMIT_MS);
    expect(await answer).toEqual(failed("too-long"));
    expect(setup.ended).toBe(1);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: one that doesn't end when told to may still run: the answer says so, and the lock and its folder stay until it has", async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    pc.computer.ends = false;
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.clock.advance(INSTALL_LIMIT_MS);
    await vi.waitFor(() => expect(setup.ended).toBe(1));
    pc.clock.advance(END_MS);
    expect(await answer).toEqual(failed("timed-out"));
    expect(INSTALL_WORDS.failed["timed-out"]("Codex")).toBe(
      "Installing Codex is taking longer than usual. It may still finish by itself.",
    );
    expect(pc.left()).toHaveLength(2);
    const other = windowsComputer({ home: pc.home, installs: madeUp().installs });
    expect(await other.install("claude")).toEqual(failed("busy"));
    expect(await pc.install("claude")).toEqual(failed("busy"));
    // It did finish by itself: the row says so with no press.
    pc.there.add("claude");
    setup.exit(0);
    await vi.waitFor(() => expect(pc.row("claude").state).toBe("not-signed-in"));
    expect(pc.left()).toEqual([]);
  });

  it.each([
    ["Windows closes its folder", CLOSE_FOLDER_MS, "cannot-start"],
    ["it is made ready", PREPARE_LIMIT_MS, "too-long"],
  ] as const)(
    "#2109: when %s for too long, that ends it, and what comes late starts nothing",
    async (_, ms, reason) => {
      const late = Promise.withResolvers<void>();
      const { installs, attempts, release } = madeUp(() => late.promise);
      const pc = windowsComputer({ installs });
      if (ms === CLOSE_FOLDER_MS) pc.computer.closes = undefined;
      const answer = pc.install("claude");
      const closes = await pc.begun(ICACLS);
      if (ms === PREPARE_LIMIT_MS) await vi.waitFor(() => expect(attempts).toHaveLength(1));
      pc.clock.advance(ms - 1);
      expect(await Promise.race([answer, "waits"])).toBe("waits");
      pc.clock.advance(1);
      expect(await answer).toEqual(failed(reason));
      closes.exit(0);
      late.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(names(pc)).toEqual(["icacls.exe"]);
      expect(release).toHaveBeenCalledTimes(attempts.length);
      // Nor does a call it kept.
      if (attempts.length > 0)
        expect(() => attempts[0]!.help({ command: POWERSHELL, args: [] })).toThrow("over");
      expect(pc.left()).toEqual([]);
    },
  );

  it("#5944: nothing starts once the engine is closing, whatever the install was at, and the close waits for nothing that hangs", async () => {
    const never = new Promise<void>(() => {});
    for (const at of ["look", "folder", "ready", "last look"] as const) {
      const { installs, attempts } = madeUp(() => {
        if (at === "last look") pc.computer.look = never;
        return at === "ready" ? never : undefined;
      });
      const pc = windowsComputer({ installs });
      if (at === "look") pc.computer.look = never;
      if (at === "folder") pc.computer.closes = undefined;
      const answer = pc.install("claude");
      if (at === "folder") await pc.begun(ICACLS);
      if (at === "ready" || at === "last look")
        await vi.waitFor(() => expect(attempts).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 5));
      const before = pc.started.length;
      await pc.work.close();
      expect(await answer).toEqual(CLOSING);
      expect(pc.started.slice(before), at).toEqual([]);
      expect(names(pc)).not.toContain(SETUP);
      expect(pc.left(), at).toEqual([]);
    }
  });

  it("#5944: a close in the same moment as a step's end starts nothing more", async () => {
    const { installs, attempts } = madeUp();
    const pc = windowsComputer({ installs });
    pc.computer.closes = undefined;
    void pc.install("claude");
    (await pc.begun(ICACLS)).exit(0);
    await pc.work.close();
    expect(attempts).toEqual([]);
    expect(names(pc)).toEqual(["icacls.exe"]);
  });

  it("#2109: the engine's close ends the installer, also right as it is said to have started, and waits until its folder is gone", async () => {
    for (const early of [false, true]) {
      const pc = windowsComputer({ installs: madeUp().installs });
      let closing: Promise<void> | undefined;
      if (early)
        pc.work.subscribe(() => {
          if (pc.row("claude").installStep === "place") closing ??= pc.work.close();
        });
      const answer = pc.install("claude");
      const setup = await pc.begun(SETUP);
      await (closing ?? pc.work.close());
      expect(closing !== undefined).toBe(early);
      expect(setup.ended).toBe(1);
      expect(pc.left()).toEqual([]);
      expect(await answer).toEqual(CLOSING);
    }
  });

  it("#2109: the engine's close waits no longer than a few seconds for one that doesn't end", async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    pc.computer.ends = false;
    void pc.install("claude");
    const setup = await pc.begun(SETUP);
    const closed = pc.work.close();
    await vi.waitFor(() => expect(setup.ended).toBe(1));
    expect(await Promise.race([closed, "waits"])).toBe("waits");
    pc.clock.advance(END_MS);
    await closed;
    // It may still run, so its folder stays for the next start.
    expect(pc.left()).toHaveLength(2);
  });

  it("#2109: letting go of what was checked happens once, and an error in it changes nothing", async () => {
    const { installs, release } = madeUp();
    release.mockImplementation(() => {
      throw new Error("made up");
    });
    const pc = windowsComputer({ installs });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.there.add("claude");
    setup.exit(0);
    expect(await answer).toEqual({ result: "installed" });
    expect(release).toHaveBeenCalledTimes(1);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: a bot's run stopped before the start starts nothing, and nothing more is made ready", async () => {
    for (const early of [true, false]) {
      const stop = new AbortController();
      const { installs, attempts } = madeUp((at) => {
        stop.abort();
        expect(() => at.help({ command: POWERSHELL, args: [] })).toThrow("over");
      });
      const pc = windowsComputer({ installs });
      if (early) stop.abort();
      const began = vi.fn<() => void>();
      const answer = await pc.work.installUnlessStopped("claude", stop.signal, began);
      expect(answer).toEqual({ value: failed("cannot-start") });
      expect(began).not.toHaveBeenCalled();
      expect(names(pc)).toEqual(early ? [] : ["icacls.exe"]);
      expect(attempts).toHaveLength(early ? 0 : 1);
    }
  });

  it("#2109: one at a time for the person, also with another copy of Clawtrate", async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    const cwd = mkdtempSync(join(pc.home, "other-"));
    const other = windowsComputer({ cwd, home: pc.home, installs: madeUp().installs });
    expect(await other.install("claude")).toEqual(failed("busy"));
    pc.there.add("claude");
    setup.exit(0);
    await answer;
    const again = other.install("claude");
    const setupAgain = await other.begun(SETUP);
    other.there.add("claude");
    setupAgain.exit(0);
    expect(await again).toEqual({ result: "installed" });
  });

  it("#2109: a program that is there is never installed again, also one that came during a look already under way", async () => {
    const early = windowsComputer({ installs: madeUp().installs });
    early.there.add("claude");
    expect(await early.install("claude")).toEqual({ result: "already" });
    expect(early.started).toEqual([]);

    const looks = Promise.withResolvers<void>();
    const { installs } = madeUp(() => {
      // Another look begins, and finds none; then the program comes.
      pc.computer.look = looks.promise;
      void pc.work.lookAll();
      pc.computer.look = undefined;
      pc.there.add("claude");
      setTimeout(looks.resolve, 5);
    });
    const pc = windowsComputer({ installs });
    const answer = pc.install("claude");
    expect(await Promise.race([answer, pc.begun(SETUP)])).toEqual({ result: "already" });
    expect(names(pc)).toEqual(["icacls.exe"]);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: is offered only where Windows' own programs can be run, on a drive of this PC, and with the engine's folder in the person's", async () => {
    for (const without of [POWERSHELL, ICACLS]) {
      const pc = windowsComputer({ installs: madeUp().installs, without: [without] });
      await pc.work.lookAll();
      expect(pc.row("claude").canInstall).toBe(false);
    }
    const away = windowsComputer({ installs: madeUp().installs, cwd: tempDir("elsewhere-") });
    const share = windowsComputer({
      installs: madeUp().installs,
      isPlain: (path) => !path.endsWith("installs"),
    });
    for (const pc of [away, share]) {
      await pc.work.lookAll();
      expect(pc.row("claude").canInstall).toBe(false);
    }
    expect(
      ["C:\\Users\\Ada", "\\\\server\\Ada", "C:\\Users\\..\\Ada", "C:/Users"].map(isPlainPath),
    ).toEqual([true, false, false, false]);
  });
});
