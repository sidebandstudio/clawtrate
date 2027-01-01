// What every install on Windows keeps to, whichever agent's (`agents/install-windows.ts`), with a
// made-up installer on a made-up computer. What Windows itself does is in
// install-windows.windows.test.ts.
import type * as fsModule from "node:fs";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { madeNotes } from "../src/agents/install-left.ts";
import { INSTALL_WORDS } from "../src/agents/install-line.ts";
import type { InstallerGet } from "../src/agents/install.ts";
import {
  CLOSE_FOLDER_MS,
  COUNT_MS,
  END_MS,
  HOLDER_END_MS,
  isPlainPath,
  LOOK_LIMIT_MS,
  PREPARE_LIMIT_MS,
  REMOVE_AGAIN_MS,
  REMOVE_TRIES,
  WINDOWS_INSTALLS,
  windowsInstallsNow,
  windowsPlaces,
  type WindowsAttempt,
  type WindowsInstall,
} from "../src/agents/install-windows.ts";
import { JOB_EMPTY, MAY_INSTALL_MS } from "../src/agents/install-windows-check.ts";
import { INSTALL_LIMIT_MS, INSTALL_SETTLE_MS, spawnSetUpProgram } from "../src/agents/setup.ts";
import { readHelp } from "../src/help.ts";
import type { HelpAnswer } from "../src/wire/frames.ts";
import { ICACLS, JOB, madeUpJob, nameOf, POWERSHELL, windowsComputer } from "./windows-installs.ts";

const SETUP = "setup.exe";
/** What the made-up disk does: names of files it holds, no room, times that move, reads it blocks. */
const disk = vi.hoisted(() => ({
  holds: [] as string[],
  tries: 0,
  full: false,
  moves: false,
  blocked: 0,
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof fsModule>();
  const error = (code: string) => Object.assign(new Error("made up"), { code });
  let moved = 0n;
  return {
    ...fs,
    unlinkSync(path: string) {
      if (!disk.holds.some((name) => path.endsWith(name))) return fs.unlinkSync(path);
      disk.tries += 1;
      throw error("EBUSY");
    },
    mkdtempSync(prefix: string) {
      if (disk.full) throw error("ENOSPC");
      return fs.mkdtempSync(prefix);
    },
    lstatSync(path: string, options: { bigint: true }) {
      if (disk.blocked > 0 && /clawtrate-install-\w+$/u.test(path)) {
        disk.blocked -= 1;
        throw error("EBUSY");
      }
      const found = fs.lstatSync(path, options);
      if (!disk.moves || options?.bigint !== true) return found;
      moved += 1_000_000n;
      return Object.assign(found, { birthtimeNs: moved, ctimeNs: moved, mtimeNs: moved });
    },
  };
});
beforeEach(
  () => void Object.assign(disk, { holds: [], tries: 0, full: false, moves: false, blocked: 0 }),
);
const CLOSING = { refused: "The engine is closing." };
const failed = (reason: string) => ({ result: "failed", reason });

/** An installer that puts a file in its folder and is started from there, once `first` is done. */
function madeUp(first: (at: WindowsAttempt) => Promise<void> | void = () => {}) {
  const attempts: WindowsAttempt[] = [];
  const jobs: ReturnType<typeof madeUpJob>[] = [];
  const install: WindowsInstall = {
    files: [SETUP],
    async prepare(at) {
      attempts.push(at);
      writeFileSync(join(at.folder, SETUP), "made up");
      // As what runs it does once the check has passed.
      writeFileSync(at.checked, "");
      await first(at);
      const job = madeUpJob();
      jobs.push(job);
      return {
        job,
        launch: { command: join(at.folder, SETUP), args: ["install"] },
        failed: ({ code }) => (code === 0 ? undefined : "installer-failed"),
      };
    },
  };
  return { attempts, jobs, install, installs: { claude: install } };
}

const names = (pc: ReturnType<typeof windowsComputer>) =>
  pc.started.map(({ launch }) => nameOf(launch));
/** What closes the folder before anything else starts. */
const CLOSED = ["icacls.exe", "icacls.exe"];
/** Long enough for what a test expects not to come. */
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 20));

/** What the install answers; or "started", once `count` installers have, which a test then sees. */
const unlessStarted = (
  answer: Promise<unknown>,
  pc: ReturnType<typeof windowsComputer>,
  count = 1,
) =>
  Promise.race([
    answer,
    vi
      .waitFor(() =>
        expect(names(pc).filter((name) => name === SETUP).length).toBeGreaterThanOrEqual(count),
      )
      .then(
        () => "started",
        () => answer,
      ),
  ]);

describe("an install on Windows", () => {
  it("#2109: is off: every row there offers none, a press starts nothing, and nothing is looked for or touched", async () => {
    expect(windowsInstallsNow()).toEqual({});
    const pc = windowsComputer({});
    await pc.work.lookAll();
    expect([pc.row("claude").canInstall, pc.row("codex").canInstall]).toEqual([false, false]);
    expect(await pc.install("claude")).toEqual(failed("not-supported"));
    expect(pc.started).toEqual([]);
    expect(pc.computer.asked).toEqual([]);
    expect(readdirSync(pc.home)).toEqual([]);
    expect(Object.keys(WINDOWS_INSTALLS)).toEqual(["claude", "codex"]);
  });

  it("#2109: runs the agent's installer from a new folder closed to everyone but the person, and the folder goes", async () => {
    const { installs, attempts } = madeUp((at) => {
      at.help({ command: POWERSHELL, args: ["help"] });
      at.talk({ command: POWERSHELL, args: ["talk"] }, () => undefined);
    });
    const pc = windowsComputer({ installs });
    await pc.work.lookAll();
    expect([pc.row("claude").canInstall, pc.row("codex").canInstall]).toEqual([true, false]);
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    const { folder, windows } = attempts[0]!;
    expect(dirname(folder)).toBe(pc.temp);
    // Closed before anything was put in it.
    expect(names(pc)).toEqual([...CLOSED, "powershell.exe", "powershell.exe", SETUP]);
    expect(pc.started.slice(0, 2).map(({ launch }) => launch.args)).toEqual([
      [folder, "/reset", "/q"],
      [folder, "/inheritance:r", "/grant:r", "*S-1-3-4:(OI)(CI)F", "*S-1-5-18:(OI)(CI)RX", "/q"],
    ]);
    // Each start has exactly the fixed environment.
    for (const { launch } of pc.started) expect(launch.env).toEqual(windows.env);
    expect(pc.started.map(({ launch }) => launch.cwd)).toEqual([
      ...[pc.temp, pc.temp, folder, folder, pc.home],
    ]);
    expect(pc.row("claude")).toMatchObject({ installing: true, installStep: "place" });
    pc.there.add("claude");
    setup.exit(0);
    expect(await answer).toEqual({ result: "installed" });
    expect(pc.row("claude")).toMatchObject({ installing: false, state: "not-signed-in" });
    expect(pc.started.map(({ ended }) => ended)).toEqual([0, 0, 1, 1, 0]);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: a program it starts gets the fixed environment and nothing of the engine's, as Node starts it", async () => {
    const out = join(tempDir("environment-"), "env.json");
    vi.stubEnv("NODE_V8_COVERAGE", join(dirname(out), "coverage"));
    vi.stubEnv("ENGINE_MARKER", "from-the-engine");
    onTestFinished(() => void vi.unstubAllEnvs());
    const profile = { USERPROFILE: "C:\\Users\\Ada", LOCALAPPDATA: "/made-up/AppData/Local" };
    const yes = () => true;
    const { env } = windowsPlaces(profile, "/made-up", yes, yes, "x64")!;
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
            prepare: async () => ({
              ...{ launch: { command, args: [] }, job: madeUpJob() },
              failed: () => undefined,
            }),
          },
        },
      });
      expect(await pc.install("claude")).toEqual(failed("cannot-start"));
      expect(names(pc)).toEqual(CLOSED);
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
      "Clawtrate couldn't read or change a Windows setting it needs (PATH), so it didn't install Codex.",
    ],
    [
      "could-not-check",
      "Clawtrate couldn't check whether this PC allows the installer, so it didn't run it. Whoever manages this PC can help.",
    ],
    ["check-too-long", "Clawtrate couldn't finish checking the installer, so it didn't run it."],
  ] as const)(
    "#2109: the agent's own reason %s is the answer, and nothing starts",
    async (reason, words) => {
      const pc = windowsComputer({
        installs: { claude: { files: [], prepare: async () => reason } },
      });
      expect(await pc.install("claude")).toEqual(failed(reason));
      expect(INSTALL_WORDS.failed[reason]("Codex")).toBe(words);
      expect(names(pc)).toEqual(CLOSED);
      expect(pc.left()).toEqual([]);
    },
  );

  it.each(["claude", "codex"] as const)(
    "#2109: an engine with administrator rights installs no %s: PowerShell says so first, nothing is fetched or run, and the command for an install by hand stays",
    async (agent) => {
      const get = vi.fn<InstallerGet>();
      const pc = windowsComputer({ installs: WINDOWS_INSTALLS, get });
      await pc.work.lookAll();
      const { installCommand } = pc.row(agent);
      pc.computer.may = "administrator";
      expect(await pc.install(agent)).toEqual(failed("as-administrator"));
      expect(names(pc)).toEqual([...CLOSED, "powershell.exe"]);
      expect(pc.started.at(-1)!.launch.args.at(-1)).toContain("WindowsBuiltInRole]::Administrator");
      expect(get).not.toHaveBeenCalled();
      expect(installCommand).not.toBeNull();
      expect(pc.row(agent)).toMatchObject({ canInstall: true, installCommand });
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

  it.each(["AppData", join("AppData", "Local", "Temp"), join("AppData", "Local", "Clawtrate")])(
    "#2109: a link at %s on the way is refused, and nothing is put where it leads",
    async (link) => {
      const elsewhere = tempDir("elsewhere-");
      const pc = windowsComputer({ installs: madeUp().installs });
      const path = join(pc.home, link);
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
      expect(names(pc)).toEqual(when === "as Windows closed it" ? ["icacls.exe"] : CLOSED);
      expect(readFileSync(join(folder, SETUP), "utf8")).toBe("somebody else's");
      expect(existsSync(`${folder}.moved`)).toBe(true);
    },
  );

  it("#2109: every install has a new folder, and only that goes: after a failure too, what else is in it or beside it stays", async () => {
    const { installs, attempts } = madeUp((at) => {
      if (attempts.length === 2) writeFileSync(join(at.folder, "keep.txt"), "the person's");
      throw new Error("made up");
    });
    const pc = windowsComputer({ installs });
    // Named as an install's, with an installer's file in it, and no engine made it.
    const own = join(pc.temp, "clawtrate-install-a1B2C3");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, SETUP), "the person's");
    expect(await pc.install("claude")).toEqual(failed("cannot-start"));
    expect(pc.left()).toEqual([basename(own)]);
    expect(await pc.install("claude")).toEqual(failed("cannot-start"));
    const [first, second] = attempts.map(({ folder }) => folder);
    expect(new Set([first, second, own]).size).toBe(3);
    expect(readdirSync(second!)).toEqual(["keep.txt"]);
    expect(readdirSync(own)).toEqual([SETUP]);
  });

  it("#2109: two installs at once have a folder each, and the end of one leaves the other's", async () => {
    const claude = madeUp();
    const codex = madeUp();
    const pc = windowsComputer({ installs: { claude: claude.install, codex: codex.install } });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    void pc.install("codex");
    await vi.waitFor(() => expect(names(pc).filter((name) => name === SETUP)).toHaveLength(2));
    setup.exit(1);
    expect(await answer).toEqual(failed("installer-failed"));
    expect(pc.left()).toEqual([basename(codex.attempts[0]!.folder)]);
    expect(readdirSync(codex.attempts[0]!.folder)).toEqual(["checked", SETUP]);
  });

  it("#2109: its folder stays the one that was made whatever happens to its times", async () => {
    disk.moves = true;
    const pc = windowsComputer({ installs: madeUp().installs });
    const answer = pc.install("claude");
    const setup = await Promise.race([answer, pc.begun(SETUP)]);
    expect(setup).toHaveProperty("launch");
    pc.started.at(-1)!.exit(1);
    await answer;
    expect(pc.left()).toEqual([]);
  });

  it.each(["its folder is made", "it is made ready"])(
    "#2109: with no room as %s, the person reads that the disk is full, and nothing starts",
    async (when) => {
      const { installs } = madeUp(() => {
        throw Object.assign(new Error("made up"), { code: "ENOSPC" });
      });
      const pc = windowsComputer({ installs });
      disk.full = when === "its folder is made";
      expect(await pc.install("claude")).toEqual(failed("disk-full"));
      expect(names(pc)).not.toContain(SETUP);
      expect(pc.left()).toEqual([]);
      expect(INSTALL_WORDS.failed["disk-full"]()).toBe(
        "The computer your bots live on is full. Make some room there, then try again.",
      );
    },
  );

  it.each([
    ["once", 1],
    ["for good", Infinity],
  ])(
    "#2109: when Windows blocks a look at its folder %s, the folder is tried again for a while, and only then left",
    async (_, times) => {
      const { installs } = madeUp(() => {
        disk.blocked = times;
        throw new Error("made up");
      });
      const pc = windowsComputer({ installs });
      const answer = pc.install("claude");
      let over = false;
      void answer.then(() => (over = true));
      let waited = 0;
      await vi.waitFor(
        () => {
          pc.clock.advance(REMOVE_AGAIN_MS);
          waited += 1;
          expect(over).toBe(true);
        },
        { interval: 1 },
      );
      expect(await answer).toEqual(failed("cannot-start"));
      expect(pc.left()).toHaveLength(times === 1 ? 0 : 1);
      if (times !== 1) expect(waited).toBeGreaterThanOrEqual(REMOVE_TRIES);
    },
  );

  it.each([
    ["it is made ready", PREPARE_LIMIT_MS],
    ["the last look goes on", LOOK_LIMIT_MS],
  ])(
    "#2109: nothing starts once the time is up as %s, also before its timer says so",
    async (_, ms) => {
      const looks = Promise.withResolvers<void>();
      const { installs } = madeUp((at) => {
        if (ms === LOOK_LIMIT_MS) return void (pc.computer.look = looks.promise);
        // As when the timers come late: the time has passed, and none was called.
        pc.clock.jump(ms);
        expect(() => at.help({ command: POWERSHELL, args: [] })).toThrow("over");
      });
      const pc = windowsComputer({ installs });
      const answer = pc.install("claude");
      if (ms === LOOK_LIMIT_MS) {
        await vi.waitFor(() => expect(pc.computer.looks).toBe(2));
        pc.clock.jump(ms);
        looks.resolve();
      }
      expect(await Promise.race([answer, pc.begun(SETUP)])).toEqual(failed("cannot-start"));
      expect(names(pc)).toEqual(CLOSED);
      expect(pc.left()).toEqual([]);
    },
  );

  it.each(["help", "talk"] as const)(
    "#2109: a late %s call cannot start a helper or stop a running installer",
    async (kind) => {
      const { installs, attempts } = madeUp((at) => {
        const ask = () => {
          const launch = { command: POWERSHELL, args: [] };
          try {
            if (kind === "help") at.help(launch);
            else at.talk(launch, () => undefined);
          } catch {
            // Refusing a late call must leave the installer running.
          }
        };
        at.after(1_000, ask);
        at.after(LOOK_LIMIT_MS, ask);
      });
      const pc = windowsComputer({ installs });
      const answer = pc.install("claude");
      const setup = await pc.begun(SETUP);
      pc.clock.advance(1_000);
      pc.clock.advance(LOOK_LIMIT_MS - 1_000);
      const aborted = attempts[0]!.over.aborted;
      pc.there.add("claude");
      setup.exit(0);
      expect(await answer).toEqual({ result: "installed" });
      expect(aborted).toBe(false);
      expect(setup.ended).toBe(0);
      expect(names(pc)).toEqual([...CLOSED, SETUP]);
    },
  );

  it("#2109: an installer that ended well in time counts as that, also where its timer was about to come", async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.clock.jump(INSTALL_LIMIT_MS);
    pc.there.add("claude");
    setup.exit(0);
    expect(await answer).toEqual({ result: "installed" });
  });

  it("#2109: when the installer ends late, the row says at once what is there, also while a helper still runs: that keeps the lock and the folder", async () => {
    const { installs } = madeUp((at) => void at.help({ command: POWERSHELL, args: [] }));
    const pc = windowsComputer({ installs });
    pc.computer.stubborn = [SETUP, "powershell.exe"];
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.clock.advance(INSTALL_LIMIT_MS);
    await vi.waitFor(() => expect(setup.ended).toBe(1));
    pc.clock.advance(END_MS);
    expect(await answer).toEqual(failed("timed-out"));
    pc.there.add("claude");
    setup.exit(0);
    await vi.waitFor(() => expect(pc.row("claude").state).toBe("not-signed-in"));
    expect(pc.left()).toHaveLength(1);
    const other = windowsComputer({ home: pc.home, installs: madeUp().installs });
    expect(await other.install("claude")).toEqual(failed("busy"));
    (await pc.begun(POWERSHELL)).exit(0);
    await vi.waitFor(() => expect(pc.left()).toEqual([]));
  });

  it("#2109: the engine's close waits seven seconds at most, for an installer that ends late and files that Windows holds then", async () => {
    const { install } = madeUp((at) => writeFileSync(join(at.folder, "second.txt"), "made up"));
    const files = [SETUP, "second.txt"];
    const pc = windowsComputer({ installs: { claude: { ...install, files } } });
    disk.holds = files;
    pc.computer.stubborn = [SETUP];
    void pc.install("claude");
    const setup = await pc.begun(SETUP);
    let closed = false;
    const closing = pc.work.close().then(() => (closed = true));
    pc.clock.advance(END_MS - 1);
    setup.exit(1);
    for (let tries = 1; tries <= REMOVE_TRIES; tries += 1) {
      await vi.waitFor(() => expect(disk.tries).toBe(tries), { interval: 1 });
      expect(closed).toBe(false);
      pc.clock.advance(REMOVE_AGAIN_MS);
    }
    await vi.waitFor(() => expect(closed).toBe(true));
    await closing;
    expect(END_MS + REMOVE_TRIES * REMOVE_AGAIN_MS).toBe(7_000);
    // What Windows holds stays.
    expect(pc.left()).toHaveLength(1);
  });

  it("#2109: an installer that takes too long is ended", async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.clock.advance(INSTALL_LIMIT_MS);
    expect(await answer).toEqual(failed("too-long"));
    expect(setup.ended).toBe(1);
    expect(pc.left()).toEqual([]);
    expect(INSTALL_WORDS.failed["too-long"]("Codex")).toBe(
      "Codex didn't finish installing. It took too long, so Clawtrate stopped its installer.",
    );
  });

  /** An install by then: its installer runs, and its job's end is the test's to say. */
  const inJob = async () => {
    const { installs, jobs } = madeUp();
    const pc = windowsComputer({ installs });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    const job = jobs[0]!;
    job.counts = false;
    /** What another copy of Clawtrate answers meanwhile. */
    const busy = () =>
      windowsComputer({ home: pc.home, installs: madeUp().installs }).install("claude");
    return { pc, answer, setup, job, busy };
  };
  const ENDS = {
    "its own end": "installed",
    "the time limit": "too-long",
    "the engine's close": undefined,
  } as const;
  it.each(Object.keys(ENDS) as (keyof typeof ENDS)[])(
    "#2109: after %s, the answer, the folder and the lock wait until Windows counts no program of the installer's: one that it started can outlast it",
    async (how) => {
      const { pc, answer, setup, job, busy } = await inJob();
      pc.there.add("claude");
      let closed: Promise<unknown> | undefined;
      if (how === "its own end") setup.exit(0);
      else if (how === "the time limit") pc.clock.advance(INSTALL_LIMIT_MS);
      else closed = pc.work.close();
      await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
      // The installer itself has ended by now.
      await aWhile();
      expect(await Promise.race([closed ?? answer, "waits"])).toBe("waits");
      expect(pc.left()).toHaveLength(1);
      expect(await busy()).toEqual(failed("busy"));
      job.exit(JOB_EMPTY);
      await closed;
      const reason = ENDS[how];
      expect(await answer).toEqual(
        reason === undefined
          ? CLOSING
          : reason === "installed"
            ? { result: reason }
            : failed(reason),
      );
      expect(pc.left()).toEqual([]);
      expect(job.end).not.toHaveBeenCalled();
    },
  );

  it("#2109: with a program of it still there after five seconds the answer says so, and the folder and the lock wait on", async () => {
    const { pc, answer, setup, job, busy } = await inJob();
    setup.exit(0);
    await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
    await aWhile();
    pc.clock.advance(END_MS);
    expect(await answer).toEqual(failed("timed-out"));
    expect(pc.left()).toHaveLength(1);
    expect(await busy()).toEqual(failed("busy"));
    pc.there.add("claude");
    job.exit(JOB_EMPTY);
    await vi.waitFor(() => expect(pc.row("claude").state).toBe("not-signed-in"));
    await vi.waitFor(() => expect(pc.left()).toEqual([]));
  });

  /** What asked Windows for the job by its name so far. */
  const asked = (pc: ReturnType<typeof windowsComputer>) =>
    pc.started.filter(({ launch }) => launch.args.at(-1)!.includes("'gone'"));
  /** The next of them, after `before` others. */
  const asks = (pc: ReturnType<typeof windowsComputer>, before: number) =>
    vi.waitFor(() => {
      expect(asked(pc)).toHaveLength(before + 1);
      return asked(pc)[before]!;
    });

  it.each(["while the installer runs", "while it counts"])(
    "#2109: when what holds the job dies %s, nobody has counted, so the folder and the lock stay until Windows has the job no more",
    async (when) => {
      const { pc, answer, setup, job, busy } = await inJob();
      pc.computer.jobIs = "there";
      if (when === "while it counts") {
        setup.exit(0);
        await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
      }
      job.exit(1);
      // Windows then ends the installer, which says no more than that.
      setup.exit(0);
      await aWhile();
      pc.clock.advance(END_MS);
      expect(await answer).toEqual(failed("timed-out"));
      expect((await asks(pc, 0)).launch.args.at(-1)).toContain(`'${JOB}'`);
      const waits = async () => {
        await aWhile();
        expect(pc.left()).toHaveLength(1);
        expect(await busy()).toEqual(failed("busy"));
        expect(await unlessStarted(pc.install("claude"), pc, 2)).toEqual(failed("busy"));
      };
      await waits();
      // PowerShell says something else, then nothing in its time.
      pc.computer.jobIs = "something else";
      pc.clock.advance(COUNT_MS);
      await asks(pc, 1);
      await waits();
      pc.computer.jobIs = undefined;
      pc.clock.advance(COUNT_MS);
      const silent = await asks(pc, 2);
      // No second one beside it.
      pc.clock.advance(COUNT_MS);
      await waits();
      expect(asked(pc)).toHaveLength(3);
      expect(silent.ended).toBe(0);
      pc.clock.advance(MAY_INSTALL_MS - COUNT_MS);
      await vi.waitFor(() => expect(silent.ended).toBeGreaterThan(0));
      await waits();
      // Gone: what was left is cleared, the row says what is there, and the next press installs.
      pc.computer.jobIs = "gone";
      pc.there.add("claude");
      pc.clock.advance(COUNT_MS);
      await vi.waitFor(() => expect(pc.left()).toEqual([]));
      await vi.waitFor(() => expect(pc.row("claude").state).toBe("not-signed-in"));
      pc.there.clear();
      const again = pc.install("claude");
      const second = await vi.waitFor(() => {
        const [, found] = pc.started.filter(({ launch }) => nameOf(launch) === SETUP);
        expect(found).toBeDefined();
        return found!;
      });
      pc.there.add("claude");
      second.exit(0);
      expect(await again).toEqual({ result: "installed" });
      expect(pc.left()).toEqual([]);
    },
  );

  it.each(["ends", "doesn't end even then"])(
    "#2109: when what holds the job hangs, it is ended after a minute, %s, and once Windows has the job no more the lock is free",
    async (how) => {
      const { pc, answer, setup, job, busy } = await inJob();
      pc.computer.jobIs = "there";
      if (how === "ends") job.end.mockImplementation(async () => job.exit(1));
      setup.exit(0);
      await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
      await aWhile();
      pc.clock.advance(END_MS);
      expect(await answer).toEqual(failed("timed-out"));
      await aWhile();
      pc.clock.advance(COUNT_MS - 1);
      await aWhile();
      expect(job.end).not.toHaveBeenCalled();
      expect(asked(pc)).toEqual([]);
      pc.clock.advance(1);
      await vi.waitFor(() => expect(job.end).toHaveBeenCalledOnce());
      await asks(pc, 0);
      await aWhile();
      expect(pc.left()).toHaveLength(1);
      expect(await busy()).toEqual(failed("busy"));
      pc.computer.jobIs = "gone";
      pc.clock.advance(COUNT_MS);
      await vi.waitFor(() => expect(pc.left()).toEqual([]));
      const again = pc.install("claude");
      expect(await unlessStarted(again, pc, 2)).toBe("started");
    },
  );

  it.each(["what holds the job hangs", "what holds the job counts late"])(
    "#2109: an installer that may still run stays an install in the row, with no command, also while %s, until it has ended and a look has said what is there",
    async (why) => {
      const { pc, answer, job } = await inJob();
      pc.computer.jobIs = "there";
      pc.clock.advance(INSTALL_LIMIT_MS);
      await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
      await aWhile();
      const rows: unknown[] = [];
      const note = () => {
        const { installing, installStep, installCommand: command, state } = pc.row("claude");
        rows.push({ installing, installStep, command, state });
      };
      const unwatch = pc.work.subscribe(note);
      const may = { installing: true, installStep: undefined, command: null };
      // No step any more from then on, also while the look before the answer goes on.
      const look = Promise.withResolvers<void>();
      pc.computer.look = look.promise;
      pc.clock.advance(END_MS);
      await vi.waitFor(() => expect(rows.at(-1)).toMatchObject(may));
      look.resolve();
      pc.computer.look = undefined;
      expect(await answer).toEqual(failed("timed-out"));
      await aWhile();
      note();
      expect(rows.at(-1)).toEqual({ ...may, state: "not-found" });
      // Check again looks, and the row still says it.
      await pc.work.callers["agents.look"]!({ fresh: true }, new AbortController().signal);
      note();
      expect(rows.at(-1)).toEqual({ ...may, state: "not-found" });
      // Get help and a bot's tool go by the same.
      expect(pc.work.isInstalling("claude")).toBe(true);
      const looked = { look: undefined, signal: new AbortController().signal };
      const help = await readHelp(pc.record, pc.work, {}, () => 0, looked);
      const { agents } = (help as { value: HelpAnswer }).value;
      expect(agents.find(({ agent }) => agent === "claude")).toMatchObject({ state: "looking" });

      if (why === "what holds the job counts late") {
        pc.there.add("claude");
        job.exit(JOB_EMPTY);
      } else {
        pc.clock.advance(COUNT_MS);
        await asks(pc, 0);
        await aWhile();
        note();
        expect(rows.at(-1)).toEqual({ ...may, state: "not-found" });
        pc.there.add("claude");
        pc.computer.jobIs = "gone";
        pc.clock.advance(COUNT_MS);
      }
      await vi.waitFor(() => expect(pc.row("claude").installing).toBe(false));
      unwatch();
      // No row in between offered it: the first without the install has what the look found.
      const free = rows.filter((row) => !(row as { installing: boolean }).installing);
      const done = { installing: false, installStep: undefined, state: "not-signed-in" };
      expect(free[0]).toMatchObject(done);
      expect(free.every((row) => (row as { state: string }).state === "not-signed-in")).toBe(true);
    },
  );

  it("#2109: what holds the job and says only later that all ended, after Windows had it no more, ends nothing of a newer install", async () => {
    const { installs, jobs } = madeUp();
    const pc = windowsComputer({ installs });
    /** One that the engine waits for no more. */
    const left = async (count: number) => {
      const answer = pc.install("claude");
      expect(await unlessStarted(answer, pc, count)).toBe("started");
      const job = jobs[count - 1]!;
      job.counts = false;
      pc.started.findLast(({ launch }) => nameOf(launch) === SETUP)!.exit(0);
      await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
      await aWhile();
      pc.clock.advance(END_MS);
      expect(await answer).toEqual(failed("timed-out"));
      await aWhile();
      return job;
    };
    const first = await left(1);
    pc.clock.advance(COUNT_MS);
    await vi.waitFor(() => expect(pc.left()).toEqual([]));
    pc.computer.jobIs = "there";
    const second = await left(2);
    first.exit(JOB_EMPTY);
    await aWhile();
    expect(await unlessStarted(pc.install("claude"), pc, 3)).toEqual(failed("busy"));
    expect(pc.left()).toHaveLength(1);
    second.exit(1);
  });

  it("#2109: what asks for the job is ended once it has answered, and until it has the answer doesn't count", async () => {
    const { pc, answer, setup, job } = await inJob();
    pc.computer.jobIs = undefined;
    job.exit(1);
    setup.exit(0);
    expect(await answer).toEqual(failed("timed-out"));
    const first = await asks(pc, 0);
    pc.computer.stubborn = ["powershell.exe"];
    first.print("gone");
    await vi.waitFor(() => expect(first.ended).toBe(1));
    await aWhile();
    expect(pc.left()).toHaveLength(1);
    pc.clock.advance(END_MS);
    await aWhile();
    expect(pc.left()).toHaveLength(1);
    // It still runs, so nothing asks beside it.
    pc.clock.advance(COUNT_MS);
    await aWhile();
    expect(asked(pc)).toHaveLength(1);
    first.exit(1);
    await aWhile();
    pc.computer.jobIs = "gone";
    pc.clock.advance(COUNT_MS);
    await vi.waitFor(() => expect(pc.left()).toEqual([]));
  });

  it("#2109: the engine's close ends what asks for the job, waits for it a few seconds at most, and nothing asks any more", async () => {
    const { pc, answer, setup, job } = await inJob();
    pc.computer.jobIs = undefined;
    pc.computer.stubborn = ["powershell.exe"];
    job.exit(1);
    setup.exit(0);
    expect(await answer).toEqual(failed("timed-out"));
    const first = await asks(pc, 0);
    const closed = pc.work.close().then(() => "closed");
    await vi.waitFor(() => expect(first.ended).toBe(1));
    await aWhile();
    expect(await Promise.race([closed, "waits"])).toBe("waits");
    pc.clock.advance(END_MS);
    expect(await closed).toBe("closed");
    pc.clock.advance(3 * COUNT_MS);
    await aWhile();
    expect(asked(pc)).toHaveLength(1);
  });

  it("#2109: when what holds the job is gone before the start, nothing starts, and the folder goes", async () => {
    const { install, jobs } = madeUp();
    const pc = windowsComputer({
      installs: {
        claude: {
          ...install,
          async prepare(at) {
            const ready = await install.prepare(at);
            jobs[0]!.exit(1);
            return ready;
          },
        },
      },
    });
    expect(await unlessStarted(pc.install("claude"), pc)).toEqual(failed("cannot-start"));
    expect(names(pc)).toEqual(CLOSED);
    expect(pc.left()).toEqual([]);
  });

  it("#2109: one that doesn't end when told to may still run: the answer says so, and the lock and its folder stay until it has", async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    pc.computer.stubborn = [SETUP];
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.clock.advance(INSTALL_LIMIT_MS);
    await vi.waitFor(() => expect(setup.ended).toBe(1));
    pc.clock.advance(END_MS);
    expect(await answer).toEqual(failed("timed-out"));
    expect(INSTALL_WORDS.failed["timed-out"]("Codex")).toBe(
      "Installing Codex is taking longer than usual. It may still finish by itself.",
    );
    expect(pc.left()).toHaveLength(1);
    const other = windowsComputer({ home: pc.home, installs: madeUp().installs });
    expect(await other.install("claude")).toEqual(failed("busy"));
    expect(await pc.install("claude")).toEqual(failed("busy"));
    // It did finish by itself: the row says so with no press.
    pc.there.add("claude");
    setup.exit(0);
    await vi.waitFor(() => expect(pc.row("claude").state).toBe("not-signed-in"));
    await vi.waitFor(() => expect(pc.left()).toEqual([]));
  });

  it.each([
    ["Windows closes its folder", CLOSE_FOLDER_MS, "cannot-start"],
    ["it is made ready", PREPARE_LIMIT_MS, "cannot-start"],
  ] as const)(
    "#2109: when %s for too long, that ends it, and what comes late starts nothing",
    async (_, ms, reason) => {
      const late = Promise.withResolvers<void>();
      const { installs, attempts } = madeUp(() => late.promise);
      const pc = windowsComputer({ installs });
      if (ms === CLOSE_FOLDER_MS) pc.computer.closes = undefined;
      const answer = pc.install("claude");
      const closes = await pc.begun(ICACLS);
      if (ms === PREPARE_LIMIT_MS) await vi.waitFor(() => expect(attempts).toHaveLength(1));
      pc.clock.advance(ms - 1);
      expect(await Promise.race([answer, "waits"])).toBe("waits");
      pc.clock.advance(1);
      expect(await answer).toEqual(failed(reason));
      // Whatever the agent waits for ends with it, and no installer ran that a look could find.
      for (const { over } of attempts) expect(over.aborted).toBe(true);
      expect(pc.computer.looks).toBe(1);
      closes.exit(0);
      late.resolve();
      await aWhile();
      expect(names(pc)).toEqual(ms === CLOSE_FOLDER_MS ? ["icacls.exe"] : CLOSED);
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

  it.each([
    ["UNKNOWN", "could-not-check", "could-not-check"],
    ["UNKNOWN", undefined, "cannot-start"],
    ["ENOSPC", "could-not-check", "disk-full"],
    ["a Stop", "could-not-check", "cannot-start"],
  ] as const)(
    "#2109: when the installer's start throws %s at once, and its agent's reason for that is %s, the answer is %s",
    async (code, notStarted, reason) => {
      const { install } = madeUp();
      const prepare: WindowsInstall["prepare"] = async (at) => {
        const got = await install.prepare(at);
        return typeof got === "string" || notStarted === undefined ? got : { ...got, notStarted };
      };
      const pc = windowsComputer({ installs: { claude: { ...install, prepare } } });
      const stop = new AbortController();
      pc.computer.refuses = (launch) => {
        if (nameOf(launch) !== SETUP) return undefined;
        if (code === "a Stop") stop.abort();
        return Object.assign(new Error("made up"), { code });
      };
      const answer = await pc.work.installUnlessStopped("claude", stop.signal, () => {});
      expect(answer).toEqual({ value: failed(reason) });
      expect(names(pc)).toEqual(CLOSED);
      expect(pc.left()).toEqual([]);
    },
  );

  it("#2109: a folder that Windows only half closed gets nothing", async () => {
    const { installs, attempts } = madeUp();
    const pc = windowsComputer({ installs });
    pc.computer.closes = undefined;
    const answer = pc.install("claude");
    (await pc.begun(ICACLS)).exit(0);
    await vi.waitFor(() => expect(names(pc)).toEqual(CLOSED));
    (await pc.begun(ICACLS)).exit(5);
    expect(await answer).toEqual(failed("cannot-start"));
    expect(attempts).toEqual([]);
    expect(pc.left()).toEqual([]);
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

  /** A computer whose engine closed while Windows held the installer's file: the folder is left. */
  const leftBehind = async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    void pc.install("claude");
    await pc.begun(SETUP);
    disk.holds = [SETUP];
    const closed = pc.work.close().then(() => true);
    await vi.waitFor(async () => {
      pc.clock.advance(REMOVE_AGAIN_MS);
      expect(await Promise.race([closed, false])).toBe(true);
    });
    disk.holds = [];
    const [name] = pc.left();
    return { pc, folder: join(pc.temp, name!) };
  };
  const startsAgain = ({ home, engine }: { home: string; engine: string }, jobIs?: string) =>
    windowsComputer({ installs: madeUp().installs, home, engine, ...(jobIs && { jobIs }) });

  it("#2109: what an earlier install left goes at the next start, also where a press comes at once, and a folder that only has such a name stays", async () => {
    const { pc, folder } = await leftBehind();
    expect(readdirSync(folder)).toEqual([SETUP]);
    const other = join(pc.temp, "clawtrate-install-Other1");
    mkdirSync(other);
    writeFileSync(join(other, SETUP), "the person's");
    const again = startsAgain(pc);
    const answer = again.install("claude");
    const setup = await again.begun(SETUP);
    expect(existsSync(folder)).toBe(false);
    again.there.add("claude");
    setup.exit(0);
    expect(await answer).toEqual({ result: "installed" });
    expect(readFileSync(join(other, SETUP), "utf8")).toBe("the person's");
    expect(again.left()).toEqual([basename(other)]);
    expect(readdirSync(join(pc.engine, "installs", "left"))).toEqual([]);
  });

  it.each([
    ["while the installer runs", "ends"],
    ["while the installer runs", "doesn't end even then"],
    ["after the answer", "ends"],
    ["after the answer", "doesn't end even then"],
  ])(
    "#2109: the engine's close %s ends what holds the job too when that hangs, which %s, waits two seconds at most for it, and notes the job for the next start",
    async (when, how) => {
      const { pc, answer, setup, job } = await inJob();
      if (how === "ends") job.end.mockImplementation(async () => job.exit(1));
      if (when === "after the answer") {
        setup.exit(0);
        await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
        await aWhile();
        pc.clock.advance(END_MS);
        expect(await answer).toEqual(failed("timed-out"));
      }
      let closed = false;
      const closing = pc.work.close().then(() => (closed = true));
      if (when === "while the installer runs") {
        await vi.waitFor(() => expect(job.written).toEqual(["\n"]));
        await aWhile();
        expect(job.end).not.toHaveBeenCalled();
        pc.clock.advance(END_MS);
      }
      await vi.waitFor(() => expect(job.end).toHaveBeenCalledOnce());
      if (how !== "ends") {
        await aWhile();
        pc.clock.advance(HOLDER_END_MS - 1);
        await aWhile();
        expect(closed).toBe(false);
        pc.clock.advance(1);
      }
      await closing;
      expect(END_MS + HOLDER_END_MS).toBe(7_000);
      expect(pc.left()).toHaveLength(1);
      const notes = madeNotes(join(pc.engine, "installs", "left")).all();
      expect(notes).toEqual([expect.objectContaining({ agent: "claude", job: JOB })]);
      // Nothing asks or starts any more.
      const count = pc.started.length;
      pc.clock.advance(COUNT_MS * 3);
      await aWhile();
      expect(pc.started).toHaveLength(count);
    },
  );

  it("#2109: an install whose job the engine's close noted stays one in the next start's row, and none starts beside it, until Windows has that job no more", async () => {
    const { pc, folder } = await leftBehind();
    const notes = madeNotes(join(pc.engine, "installs", "left"));
    const [{ agent, ...made }] = notes.all() as [ReturnType<typeof notes.all>[number]];
    notes.keep(agent, { ...made, job: JOB });
    const again = startsAgain(pc, "there");
    await vi.waitFor(() => expect(asked(again)).toHaveLength(1));
    expect(asked(again)[0]!.launch.args.at(-1)).toContain(`'${JOB}'`);
    const waits = async () => {
      await aWhile();
      expect(again.row("claude")).toMatchObject({ installing: true, installCommand: null });
      expect(await again.install("claude")).toEqual(failed("busy"));
      expect(names(again)).not.toContain(SETUP);
      expect(readdirSync(folder)).toEqual([SETUP]);
    };
    await waits();
    // An engine that closes meanwhile leaves it to the one after.
    await again.work.close();
    expect(notes.all()).toEqual([{ agent, ...made, job: JOB }]);
    const last = startsAgain(pc, "there");
    await vi.waitFor(() => expect(asked(last)).toHaveLength(1));
    await aWhile();
    last.computer.jobIs = "gone";
    last.clock.advance(COUNT_MS);
    await vi.waitFor(() => expect(last.row("claude").installing).toBe(false));
    expect(existsSync(folder)).toBe(false);
    expect(notes.all()).toEqual([]);
    expect(await unlessStarted(last.install("claude"), last)).toBe("started");
  });

  it.each([
    "another folder in its place",
    "a link in its place",
    "a file of somebody else's in it",
  ])("#2109: at the next start %s stays", async (found) => {
    const { pc, folder } = await leftBehind();
    const mine = `${folder}-mine`;
    if (found.startsWith("a file")) writeFileSync(join(folder, "theirs.txt"), "theirs");
    else renameSync(folder, mine);
    if (found.startsWith("another")) mkdirSync(folder);
    if (found.startsWith("a link")) symlinkSync(mine, folder);
    if (!found.startsWith("a file")) writeFileSync(join(folder, SETUP), "theirs");
    const again = startsAgain(pc);
    await vi.waitFor(() => expect(readdirSync(join(pc.engine, "installs", "left"))).toEqual([]));
    await aWhile();
    expect(readdirSync(folder)).toEqual([found.startsWith("a file") ? "theirs.txt" : SETUP]);
    expect(again.started).toEqual([]);
  });

  it.each(["the engine closes", "two seconds have passed"])(
    "#2109: the clear-up of what six installs left, all of it held by Windows, is over once %s, and a later start goes on with it",
    async (ends) => {
      const pc = windowsComputer({ installs: madeUp().installs });
      await pc.work.close();
      const notes = madeNotes(join(pc.engine, "installs", "left"));
      for (let i = 0; i < 6; i += 1) {
        let folder = pc.home;
        const folders = ["AppData", "Local", "Temp", `clawtrate-install-left${i}`].map((name) => {
          folder = join(folder, name);
          mkdirSync(folder, { recursive: true });
          const { dev, ino } = lstatSync(folder, { bigint: true });
          return `${dev}:${ino}`;
        });
        writeFileSync(join(folder, SETUP), "made up");
        notes.keep("claude", { folder, folders: folders.join(" ") });
      }
      disk.holds = [SETUP];
      const again = startsAgain(pc);
      await vi.waitFor(() => expect(disk.tries).toBe(1));
      if (ends === "the engine closes") {
        // No time passes meanwhile.
        const closed = again.work.close().then(() => "closed");
        expect(await Promise.race([closed, aWhile().then(() => "waits")])).toBe("closed");
      } else {
        // A press waits for it, and then goes on.
        const answer = again.install("claude");
        for (let tries = 0; tries < REMOVE_TRIES; tries += 1) {
          expect(again.started).toEqual([]);
          again.clock.advance(REMOVE_AGAIN_MS);
          await aWhile();
        }
        const setup = await again.begun(SETUP);
        disk.holds = [];
        setup.exit(1);
        await answer;
      }
      expect(pc.left()).toHaveLength(6);
      disk.holds = [];
      await startsAgain(pc).work.close();
      expect(pc.left().length).toBeLessThan(6);
      startsAgain(pc);
      await vi.waitFor(() => expect(pc.left()).toEqual([]));
    },
  );

  it("#2109: while another copy of Clawtrate installs the agent, what was left waits for a later start", async () => {
    const { pc, folder } = await leftBehind();
    const other = windowsComputer({ installs: madeUp().installs, home: pc.home });
    const answer = other.install("claude");
    const setup = await other.begun(SETUP);
    await startsAgain(pc).work.close();
    expect(existsSync(folder)).toBe(true);
    setup.exit(1);
    await answer;
    await startsAgain(pc).work.close();
    expect(existsSync(folder)).toBe(false);
  });

  it("#2109: the engine's close waits no longer than a few seconds for one that doesn't end", async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    pc.computer.stubborn = [SETUP];
    void pc.install("claude");
    const setup = await pc.begun(SETUP);
    const closed = pc.work.close();
    await vi.waitFor(() => expect(setup.ended).toBe(1));
    expect(await Promise.race([closed, "waits"])).toBe("waits");
    pc.clock.advance(END_MS);
    await closed;
    // It may still run, so its folder stays.
    expect(pc.left()).toHaveLength(1);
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
      expect(names(pc)).toEqual(early ? [] : CLOSED);
      expect(attempts).toHaveLength(early ? 0 : 1);
      // Nor does it look for the program any more.
      expect(pc.computer.looks).toBe(early ? 0 : 1);
    }
  });

  it("#2109: a Stop ends what never would, at once, and the next install can go on", async () => {
    const stop = new AbortController();
    const { installs, attempts } = madeUp(() => new Promise(() => {}));
    const pc = windowsComputer({ installs });
    const answer = pc.work.installUnlessStopped("claude", stop.signal, () => {});
    await vi.waitFor(() => expect(attempts).toHaveLength(1));
    stop.abort();
    expect(await answer).toEqual({ value: failed("cannot-start") });
    expect([attempts[0]!.over.aborted, pc.computer.looks, pc.left()]).toEqual([true, 1, []]);
    const other = windowsComputer({ home: pc.home, installs: madeUp().installs });
    void other.install("claude");
    await other.begun(SETUP);
  });

  it("#2109: a Stop ends nothing once a person waits for the install too, or its installer runs", async () => {
    for (const joined of [true, false]) {
      const stop = new AbortController();
      const ready = Promise.withResolvers<void>();
      const { installs, attempts } = madeUp(() => ready.promise);
      const pc = windowsComputer({ installs });
      const answer = pc.work.installUnlessStopped("claude", stop.signal, () => {});
      await vi.waitFor(() => expect(attempts).toHaveLength(1));
      if (joined) {
        void pc.install("claude");
        stop.abort();
      }
      ready.resolve();
      const setup = await pc.begun(SETUP);
      stop.abort();
      await aWhile();
      expect(setup.ended).toBe(0);
      pc.there.add("claude");
      setup.exit(0);
      expect(await answer).toEqual({ value: { result: "installed" } });
    }
  });

  it("#2109: a program that helps and doesn't end keeps the lock and the folder, and the answer is still of the installer", async () => {
    const { installs } = madeUp((at) => void at.help({ command: POWERSHELL, args: [] }));
    const pc = windowsComputer({ installs });
    pc.computer.stubborn = ["powershell.exe"];
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    pc.clock.advance(INSTALL_LIMIT_MS);
    await vi.waitFor(() => expect(setup.ended).toBe(1));
    pc.clock.advance(END_MS);
    expect(await answer).toEqual(failed("too-long"));
    expect(pc.left()).toHaveLength(1);
    expect(await pc.install("claude")).toEqual(failed("busy"));
    const { looks } = pc.computer;
    (await pc.begun(POWERSHELL)).exit(0);
    await vi.waitFor(() => expect(pc.left()).toEqual([]));
    await aWhile();
    expect(pc.computer.looks).toBe(looks);
  });

  it("#2109: one at a time for the person, also with another copy of Clawtrate", async () => {
    const pc = windowsComputer({ installs: madeUp().installs });
    const answer = pc.install("claude");
    const setup = await pc.begun(SETUP);
    const other = windowsComputer({ home: pc.home, installs: madeUp().installs });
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
    expect(names(pc)).toEqual(CLOSED);
    expect(pc.left()).toEqual([]);
  });

  it.each([
    ["an engine built for it", { arch: "arm64" }],
    ["the engine for x64, which Windows emulates there", { emulates: true }],
  ])(
    "#2109: isn't offered on a PC with an ARM processor, with %s, and the command for an install by hand stays",
    async (_, pc) => {
      const arm = windowsComputer({ installs: madeUp().installs, ...pc });
      await arm.work.lookAll();
      expect(arm.row("claude")).toMatchObject({
        ...{ canInstall: false, installCommand: "irm https://claude.ai/install.ps1 | iex" },
      });
      expect(await arm.install("claude")).toEqual(failed("not-supported"));
      expect(arm.started).toEqual([]);
    },
  );

  it("#2109: is offered only where Windows' own programs can be run, on a drive of this PC, and with the temporary folder in the person's", async () => {
    for (const without of [POWERSHELL, ICACLS]) {
      const pc = windowsComputer({ installs: madeUp().installs, without: [without] });
      await pc.work.lookAll();
      expect(pc.row("claude").canInstall).toBe(false);
    }
    const away = windowsComputer({ installs: madeUp().installs, local: tempDir("elsewhere-") });
    const share = windowsComputer({
      installs: madeUp().installs,
      isPlain: (path) => !path.endsWith("Local"),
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
