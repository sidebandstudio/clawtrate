import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  mountIsLocal,
  openShared,
  startKeeper,
  takeLock,
  testLock,
} from "../src/setup/attempt-lock.ts";
import { InstallRunner } from "../src/setup/install-runner.ts";
import { tempDir } from "../../../test/temp-dir.ts";

const platform = process.platform;
const lockable = platform === "darwin" || platform === "linux";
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

  it("F-502: the runner's command holds the lock while it runs and has let go when its result comes", async () => {
    const dir = tempDir("attempt-lock-");
    const file = join(dir, "attempt.lock");
    const runner = new InstallRunner();
    const states: string[] = [];
    const result = await runner.run(
      {
        program: "/bin/sh",
        args: ["-c", "echo started; /bin/sleep 1"],
        env: { PATH: "/usr/bin:/bin" },
        cwd: dir,
        timeoutMs: 10_000,
        maxBytes: 1024,
        onLine: () => {
          void testLock(file, platform).then((state) => states.push(state));
        },
      },
      () => {},
      file,
    );
    expect(result).toMatchObject({ exitCode: 0, lingering: false });
    await pause(50);
    expect(states).toEqual(["held"]);
    // Without the wait for its keeper, the lock can still be held here.
    expect(await testLock(file, platform)).toBe("free");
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
      if (platform === "darwin") {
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

  it("F-502: a lock on a mount that isn't local isn't trusted, by the mount that holds the folder", () => {
    const table = [
      "/dev/disk3s1 on / (apfs, sealed, local, read-only, journaled)",
      "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)",
      "//person@server/share on /Users/person (smbfs, nodev, nosuid, mounted by person)",
    ].join("\n");
    expect(mountIsLocal(table, "/System/Volumes/Data/Users/x/Library")).toBe(true);
    expect(mountIsLocal(table, "/Users/person/Library/Application Support/Clawtrate")).toBe(false);
    expect(mountIsLocal(table, "/Users/personal")).toBe(true);
    expect(mountIsLocal("", "/anything")).toBe(false);
  });
});
