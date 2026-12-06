import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  heldAtPath,
  KEEPER_LET_GO_MS,
  KEEPER_LOOP,
  mountIsLocal,
  openShared,
  startKeeper,
  takeLock,
  testLock,
} from "../src/setup/attempt-lock.ts";
import { InstallRunner } from "../src/setup/install-runner.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { lingeringKeeper } from "./fixtures/lingering-keeper.ts";

const platform = process.platform;
const FLOCK = "/usr/bin/flock";
/** Where a lock can be taken: macOS, or Linux with util-linux `flock`, which the lock needs there. */
const lockable = platform === "darwin" || (platform === "linux" && existsSync(FLOCK));
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until(state: string, file: string, ms = 5_000) {
  for (let waited = 0; (await testLock(file, platform)) !== state; waited += 25) {
    if (waited > ms) throw new Error(`the lock never became ${state}`);
    await pause(25);
  }
}

/** A command of the test's own leading its group: a Node program whose Node-spawned child outlives it. */
function command(seconds: number): ChildProcess {
  return spawn(
    process.execPath,
    [
      "-e",
      `require("node:child_process").spawn("/bin/sleep", ["${seconds}"], { stdio: "ignore" }).unref()`,
    ],
    { stdio: "ignore", detached: true },
  );
}

describe.skipIf(!lockable)("the attempt's lock (#1043)", () => {
  it("F-502: a keeper holds the lock while the command's group has a member, a Node program's own child included, and lets go once it has ended", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    expect(await testLock(file, platform)).toBe("free");
    // Trying it makes no file: only a keeper does.
    expect(existsSync(file)).toBe(false);
    const fd = openShared(file, platform);
    const group = command(2);
    const keeper = startKeeper(file, group.pid!, typeof fd === "number" ? fd : null, platform);
    if (typeof fd === "number") closeSync(fd);
    const exited = new Promise((done) => keeper.once("exit", done));
    await new Promise((done) => group.once("exit", done));
    // The command's own process has exited; the child it started is still in its group.
    await until("held", file);
    // Without the keeper (the descriptor alone), a Node program's child holds nothing.
    await exited;
    expect(await testLock(file, platform)).toBe("free");
  }, 20_000);

  it("F-502: the runner's command holds the lock while it runs; its keeper lets go within its next ask, and a whole-lock taker then gets it at once", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    const runner = new InstallRunner();
    const states: string[] = [];
    let seen: Promise<unknown> = Promise.resolve();
    const result = await runner.run(
      {
        program: "/bin/sh",
        args: ["-c", "echo started; /bin/sleep 2"],
        env: { PATH: "/usr/bin:/bin" },
        cwd: dir,
        timeoutMs: 10_000,
        maxBytes: 1024,
        onLine: () => {
          // macOS: held from before the command starts. Linux: once its keeper's flock has it,
          // a moment later, while the command still runs.
          seen = (async () => {
            for (let waited = 0; waited < 1_500; waited += 25) {
              const state = await testLock(file, platform);
              if (state === "held" || platform === "darwin") return states.push(state);
              await pause(25);
            }
            states.push("free");
          })();
        },
      },
      () => {},
      file,
    );
    expect(result).toMatchObject({ exitCode: 0, lingering: false, lock: { watched: true } });
    // The result doesn't wait for the keeper, which lets go at its next ask; the runner says
    // when it has, within the bound.
    const asked = Date.now();
    await runner.keepersLetGo();
    expect(Date.now() - asked).toBeLessThan(KEEPER_LET_GO_MS);
    // Then nothing of this command holds it. Without awaiting the app's own Linux flock before
    // the result, it would still be held here.
    expect(await testLock(file, platform)).toBe("free");
    // A taker of the whole lock straight after gets it with no wait at all.
    const whole = await takeLock(file, platform, 0);
    if (typeof whole === "string") throw new Error(`not taken: ${whole}`);
    await whole.release();
    await seen;
    expect(states).toEqual(["held"]);
  }, 20_000);

  const sleeps = (dir: string, seconds: string) => ({
    program: "/bin/sleep",
    args: [seconds],
    env: { PATH: "/usr/bin:/bin" },
    cwd: dir,
    timeoutMs: 10_000,
    maxBytes: 1024,
  });

  it("F-502: a keeper the runner ends once its group has gone has let go only when nothing it started still holds the lock", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    const runner = new InstallRunner({ startKeeper: lingeringKeeper(0.3) });
    const result = await runner.run(sleeps(dir, "0.2"), () => {}, file);
    expect(result).toMatchObject({ exitCode: 0, lingering: false, lock: { watched: true } });
    expect(await runner.keepersLetGo()).toBe(true);
    // Without the fix: the keeper's exit was taken for its letting go while its child held on.
    expect(await testLock(file, platform)).toBe("free");
  }, 20_000);

  it("F-502: a keeper whose group outlives a second after it was ended is still waited for, until it has gone", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    const runner = new InstallRunner({ startKeeper: lingeringKeeper(1.5) });
    await runner.run(sleeps(dir, "0.1"), () => {}, file);
    const asked = Date.now();
    // Without the fix, either the wait's own second or the keeper's exit handler's second ended
    // it with the group still there.
    expect(await runner.keepersLetGo()).toBe(true);
    expect(Date.now() - asked).toBeGreaterThan(1_000);
    expect(await testLock(file, platform)).toBe("free");
  }, 20_000);

  it("F-502: the wait for a keeper is counted, so a clock that jumps forward meanwhile (a sleep) doesn't end it", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    const runner = new InstallRunner({ startKeeper: lingeringKeeper(0.5) });
    await runner.run(sleeps(dir, "0.1"), () => {}, file);
    const waiting = runner.keepersLetGo();
    // A tenth of a second into the wait, the clock a minute on, as after the lid was closed
    // and opened.
    await pause(100);
    const now = Date.now;
    Date.now = () => now() + 60_000;
    try {
      expect(await waiting).toBe(true);
    } finally {
      Date.now = now;
    }
    expect(await testLock(file, platform)).toBe("free");
  }, 20_000);

  it("F-502: with nothing slow, the wait adds nothing: none at all with no keeper letting go", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    const runner = new InstallRunner();
    let asked = performance.now();
    expect(await runner.keepersLetGo()).toBe(true);
    expect(performance.now() - asked).toBeLessThan(5);
    await runner.run(sleeps(dir, "0.1"), () => {}, file);
    asked = performance.now();
    expect(await runner.keepersLetGo()).toBe(true);
    // The runner ends its keeper itself: a few checks at most.
    expect(performance.now() - asked).toBeLessThan(300);
    expect(await testLock(file, platform)).toBe("free");
  }, 20_000);

  it("F-502: a keeper that hasn't let go when the count runs out leaves the lock held, and the runner says so", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    const runner = new InstallRunner({ startKeeper: lingeringKeeper(1.5), keeperChecks: 5 });
    await runner.run(sleeps(dir, "0.1"), () => {}, file);
    expect(await runner.keepersLetGo()).toBe(false);
    expect(await testLock(file, platform)).toBe("held");
    await until("free", file);
    // Said once: without the fix, the keeper's own count ran out after the wait's and said it
    // again to the next wait (#1274).
    expect(await runner.keepersLetGo()).toBe(true);
  }, 20_000);

  /** A keeper whose start fails late: a child that only ever says `error`, as on EAGAIN. */
  const failsLate = (() => {
    const child = new EventEmitter();
    setTimeout(
      () => child.emit("error", Object.assign(new Error("spawn"), { code: "EAGAIN" })),
      10,
    );
    return child as unknown as ChildProcess;
  }) as unknown as typeof startKeeper;
  const sleeper = (dir: string, seconds: string) => ({
    program: "/bin/sleep",
    args: [seconds],
    env: { PATH: "/usr/bin:/bin" },
    cwd: dir,
    timeoutMs: 10_000,
    maxBytes: 1024,
  });

  it.skipIf(platform !== "darwin")(
    "F-502: when the keeper's start fails late, the app keeps the lock while the command runs, and lets go once its group has ended",
    async () => {
      const dir = tempDir("attempt-lock-");
      const file = join(dir, "attempt.lock");
      const step = new InstallRunner({ startKeeper: failsLate }).run(
        sleeper(dir, "1"),
        () => {},
        file,
      );
      await pause(300);
      // Without the fix: the app's copy was closed when the start returned, and nothing holds.
      expect(await testLock(file, platform)).toBe("held");
      expect(await step).toMatchObject({ exitCode: 0, lingering: false });
      expect(await testLock(file, platform)).toBe("free");
    },
    20_000,
  );

  it.skipIf(platform !== "darwin")(
    "F-502: with no keeper, a group that outlives its step keeps the app's lock until a later check finds it gone",
    async () => {
      const dir = tempDir("attempt-lock-");
      const file = join(dir, "attempt.lock");
      // The group, as far as the runner can tell, is still there after its step.
      let there = true;
      const runner = new InstallRunner({
        startKeeper: failsLate,
        alive: () => there,
        graceMs: 50,
        killWaitMs: 50,
      });
      expect(await runner.run(sleeper(dir, "0.1"), () => {}, file)).toMatchObject({
        lingering: true,
      });
      expect(await testLock(file, platform)).toBe("held");
      there = false;
      expect(runner.stillRunning()).toBe(false);
      // Without the fix: the app's copy stays open until it quits.
      expect(await testLock(file, platform)).toBe("free");
    },
    20_000,
  );

  it("F-502: a command whose lock can't be opened at all starts unwatched rather than not at all", async () => {
    const dir = tempDir("attempt-lock-");
    const marker = join(dir, "ran");
    const result = await new InstallRunner().run(
      {
        program: "/usr/bin/touch",
        args: [marker],
        env: { PATH: "/usr/bin:/bin" },
        cwd: dir,
        timeoutMs: 5_000,
        maxBytes: 1024,
      },
      () => {},
      // A folder that isn't there, as on a share whose locks can't be taken.
      join(dir, "missing", "attempt.lock"),
    );
    // Without the rule: on macOS, not started.
    expect(result).toMatchObject({ exitCode: 0, failed: false });
    expect(existsSync(marker)).toBe(true);
  }, 20_000);

  it("F-502: a look's try of the lock makes no file, even when the file goes while it tries", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    expect(await testLock(file, platform)).toBe("free");
    expect(existsSync(file)).toBe(false);
    for (let each = 0; each < 5; each += 1) {
      writeFileSync(file, "", { mode: 0o600 });
      // Removed by a clean-up straight after the try began. Without the fix, Linux's try named
      // the path to `flock`, which made the file again.
      const tried = testLock(file, platform);
      unlinkSync(file);
      expect(await tried).toBe("free");
      expect(existsSync(file)).toBe(false);
    }
  }, 20_000);

  it("F-502: a command doesn't start while a clean-up holds the lock whole", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    // A keeper made the file once.
    const made = openShared(file, platform);
    if (typeof made === "number") closeSync(made);
    if (platform === "linux") {
      const once = spawn("/usr/bin/flock", ["-s", file, "/bin/true"], { stdio: "ignore" });
      await new Promise((done) => once.once("exit", done));
    }
    const held = await takeLock(file, platform);
    if (typeof held === "string") throw new Error(`not taken: ${held}`);
    try {
      expect(await testLock(file, platform)).toBe("held");
      expect(await takeLock(file, platform)).toBe("held");
      // On both systems: on Linux the app's own flock takes it shared before the command starts.
      {
        const runner = new InstallRunner();
        const marker = join(dir, "ran");
        const result = await runner.run(
          {
            program: "/usr/bin/touch",
            args: [marker],
            env: { PATH: "/usr/bin:/bin" },
            cwd: dir,
            timeoutMs: 5_000,
            maxBytes: 1024,
          },
          () => {},
          file,
        );
        expect(result).toMatchObject({ failed: true });
        expect(existsSync(marker)).toBe(false);
      }
    } finally {
      await held.release();
    }
    expect(await testLock(file, platform)).toBe("free");
  }, 20_000);
});

// The keeper's loop and the mount table need no lock: they run everywhere.
describe("the attempt's lock, without a lock (#1043)", () => {
  const shells = ["/bin/sh", "/bin/dash", "/bin/bash"].filter((shell) => existsSync(shell));
  for (const shell of shells)
    it(`F-502: the keeper's loop, run by ${shell}, watches the group until it has ended, and holds when it can't ask or may not`, async () => {
      const exits = (child: ChildProcess) =>
        new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
      const group = spawn("/bin/sleep", ["1"], { stdio: "ignore", detached: true });
      const keeper = spawn(shell, ["-c", KEEPER_LOOP, "clawtrate-keeper", String(group.pid)], {
        stdio: "ignore",
      });
      const kept = exits(keeper);
      // Without the shell-safe call (dash refuses `kill -0 --`), it exits at once.
      await pause(400);
      expect(keeper.exitCode).toBeNull();
      expect(await kept).toBe(0);
      // A call it can't make: it keeps holding rather than letting go.
      const blind = spawn(shell, ["-c", KEEPER_LOOP, "clawtrate-keeper", "not-a-number"], {
        stdio: "ignore",
      });
      const ended = exits(blind);
      await pause(400);
      expect(blind.exitCode).toBeNull();
      blind.kill("SIGKILL");
      await ended;
      // Members left that are another account's: `kill` says so with the same status as "no
      // such process". Without reading its words, the keeper lets go while they run.
      const denied = spawn(
        shell,
        [
          "-c",
          `kill() { echo "kill: Operation not permitted" >&2; return 1; }; ${KEEPER_LOOP}`,
          "clawtrate-keeper",
          "4242",
        ],
        { stdio: "ignore", env: { PATH: "/usr/bin:/bin" } },
      );
      const stopped = exits(denied);
      await pause(400);
      expect(denied.exitCode).toBeNull();
      denied.kill("SIGKILL");
      await stopped;
    }, 20_000);

  for (const shell of shells)
    it(`F-502: the keeper, run by ${shell}, lets go after its asks are spent, a live group or an id it can't use alike`, async () => {
      const exits = (child: ChildProcess) =>
        new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
      const group = spawn("/bin/sleep", ["30"], { stdio: "ignore", detached: true });
      // A `sleep` that counts the keeper's pauses, one per ask, before it pauses.
      const stub = tempDir("attempt-lock-sleep-");
      writeFileSync(join(stub, "sleep"), '#!/bin/sh\necho ask >> "$ASKS"\nexec /bin/sleep "$@"\n', {
        mode: 0o755,
      });
      try {
        for (const id of [String(group.pid), "not-a-number"]) {
          const asks = join(stub, `asks-${id}`);
          const started = Date.now();
          // Five asks instead of two hours of them.
          const keeper = spawn(shell, ["-c", KEEPER_LOOP, "clawtrate-keeper", id, "5"], {
            stdio: "ignore",
            env: { PATH: `${stub}:/usr/bin:/bin`, ASKS: asks },
          });
          // Without the end: it never exits while the group lives, or on an id it can't use.
          expect(await exits(keeper)).toBe(0);
          expect(Date.now() - started).toBeLessThan(5_000);
          // All five spent: one that exits at once, or early, has fewer.
          expect(readFileSync(asks, "utf8").trim().split("\n")).toHaveLength(5);
        }
      } finally {
        process.kill(-group.pid!, "SIGKILL");
      }
    }, 20_000);

  it("F-502: a lock is the path's only while the path still names the file it was taken on", () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    writeFileSync(file, "", { mode: 0o600 });
    const fd = openSync(file, "r");
    try {
      expect(heldAtPath(fd, file)).toBe(true);
      // Removed by a clean-up and made again: the open file is no longer the path's.
      unlinkSync(file);
      expect(heldAtPath(fd, file)).toBe(false);
      writeFileSync(file, "", { mode: 0o600 });
      // Without the check, a taker would hold a lock nobody else can see.
      expect(heldAtPath(fd, file)).toBe(false);
    } finally {
      closeSync(fd);
    }
  });

  it("F-502: a lock on a mount that isn't local isn't trusted, by the mount that holds the folder", () => {
    const table = [
      "/dev/disk3s1 on / (apfs, sealed, local, read-only, journaled)",
      "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)",
      "//server/share on /Volumes/share (smbfs, nodev, nosuid, mounted by someone)",
    ].join("\n");
    expect(mountIsLocal(table, "/System/Volumes/Data/app-data")).toBe(true);
    expect(mountIsLocal(table, "/Volumes/share/Application Support/Clawtrate")).toBe(false);
    expect(mountIsLocal(table, "/Volumes/shared")).toBe(true);
    expect(mountIsLocal("", "/anything")).toBe(false);
  });

  it.skipIf(existsSync(FLOCK))(
    "F-502: on Linux without flock, nothing about the lock is known, even with no lock file (skipped where flock is installed)",
    async () => {
      const dir = tempDir("attempt-lock-");
      // Without the check: no lock file reads as free, and a look misses that nothing can be told.
      expect(await testLock(join(dir, "attempt.lock"), "linux")).toBe("unknown");
      expect(await takeLock(join(dir, "attempt.lock"), "linux")).toBe("unknown");
    },
  );
});
