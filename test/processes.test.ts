// The process checks the end-to-end runs rely on (e2e/processes.ts): a lookup that fails is
// unknown, never exited; a gated process can't run before it is recorded; and this process looks
// itself up again when ps is slow. Every process is a `sleep` or `touch` stand-in.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  gatedSpawn,
  ownIdentity,
  processIdentity,
  processVerdict,
  psIdentity,
  type Identify,
} from "../e2e/processes.ts";
import {
  children,
  deadProcess,
  identityOf,
  liveProcess,
  stopChildren,
} from "./stand-in-processes.ts";
import { tempDir } from "./temp-dir.ts";

afterAll(stopChildren);

const WORKER = join(import.meta.dirname, "gate-worker.ts");

/** A process lookup whose `ps` misbehaves as `script` says, with `timeoutMs` to answer. */
function brokenPs(script: string, timeoutMs?: number): Identify {
  const dir = tempDir("clawtrate-ps-");
  writeFileSync(join(dir, "ps"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, "ps"), 0o755);
  return psIdentity([join(dir, "ps")], timeoutMs);
}

/** A process lookup with no `ps` at all. */
function noPs(): Identify {
  return psIdentity([join(tempDir("clawtrate-empty-path-"), "ps")]);
}

const FAILURES: [string, () => Identify][] = [
  ["ps exits with an error", () => brokenPs("exit 2")],
  ["ps prints something unreadable", () => brokenPs("echo '???'")],
  // Exit status 0 with words that are not a process row must not pass for an identity.
  ["ps prints an error message", () => brokenPs("echo 'ERROR permission denied'")],
  ["ps prints a state without a start time", () => brokenPs("echo 'S permission denied'")],
  ["ps prints a zombie state without a start time", () => brokenPs("echo 'Z garbage here'")],
  [
    "ps prints more than one row",
    () => brokenPs("printf 'S    Mon Nov 16 21:00:00 2026\\nS    Mon Nov 16 21:00:01 2026\\n'"),
  ],
  ["ps cannot be run", noPs],
];

/** The PID a worker prints as `pid <n>`. */
function printedPid(worker: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let all = "";
    worker.stdout!.on("data", (chunk: Buffer) => {
      all += chunk.toString("utf8");
      const match = /^pid (\d+)$/m.exec(all);
      if (match) resolve(Number(match[1]));
    });
    worker.once("exit", () => /^pid \d+$/m.test(all) || reject(new Error(all)));
  });
}

const waitUntil = async (check: () => boolean, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

describe("a process whose identity cannot be read is unknown, never exited (B2)", () => {
  it("reports alive, exited and zombie only on positive evidence", async () => {
    const live = liveProcess();
    expect(processIdentity(live.pid)).toEqual({ state: "alive", identity: live.identity });
    expect(processIdentity(deadProcess().pid)).toEqual({ state: "exited", how: "absent" });
    // A shell that starts a child and replaces itself with a process that never reaps it. The
    // child exits only once its parent is that process, so the shell can't reap it first, or once
    // its parent is gone.
    const parent = spawn(
      "/bin/sh",
      [
        "-c",
        'p=$$; (until [ "$(ps -o command= -p "$p")" = "sleep 30" ]; do kill -0 "$p" 2>/dev/null || exit; sleep 0.01; done) & exec sleep 30',
      ],
      { stdio: "ignore" },
    );
    children.push(parent);
    let zombie = 0;
    await waitUntil(() => {
      // pgrep leaves zombies out, so look for the child in the full process table.
      const table = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
      const row = table.stdout
        .split("\n")
        .map((line) => line.trim().split(/\s+/).map(Number))
        .find(([, ppid]) => ppid === parent.pid);
      zombie = row?.[0] ?? 0;
      const seen = zombie > 1 ? processIdentity(zombie) : null;
      return seen?.state === "exited" && seen.how === "zombie";
    });
    expect(processIdentity(zombie)).toEqual({ state: "exited", how: "zombie" });
  });

  for (const pid of [-1, 0, 1, 1.5, "123"]) {
    it(`is unknown for a PID of ${JSON.stringify(pid)}: it is never looked up or signalled`, () => {
      expect(processIdentity(pid as number).state).toBe("unknown");
      expect(processVerdict(pid, "2026-11-16T21:00:00Z", processIdentity).state).toBe("unknown");
    });
  }

  it("reads the state macOS ps shows for a process that is exiting", () => {
    const live = liveProcess();
    const exiting = brokenPs("echo '?E   Mon Nov 16 21:00:00 2026    '");
    expect(exiting(live.pid)).toEqual({
      state: "alive",
      identity: "2026-11-16T21:00:00Z",
    });
  });

  it("is unknown when ps does not answer in time, while the process lives", () => {
    const live = liveProcess();
    const found = brokenPs("exec sleep 30", 500)(live.pid);
    expect(found.state).toBe("unknown");
    expect(found.state === "unknown" && found.reason).toMatch(/could not run ps/);
  }, 15_000);

  for (const [what, breakIt] of FAILURES) {
    it(`is unknown when ${what}, while the process lives`, () => {
      const live = liveProcess();
      const gone = deadProcess();
      const identify = breakIt();
      expect(identify(live.pid).state).toBe("unknown");
      expect(processVerdict(live.pid, live.identity, identify).state).toBe("unknown");
      // Absence is still positive: the kernel says so without ps.
      expect(identify(gone.pid)).toEqual({ state: "exited", how: "absent" });
    });
  }
});

describe("a process is recorded before it can run (B1)", () => {
  it("a gated command does not run until released, and keeps its PID and start time when it does", async () => {
    const dir = tempDir("clawtrate-gate-");
    const held = gatedSpawn(spawn, "touch", [join(dir, "ran")], {});
    children.push(held.child);
    const before = identityOf(held.child.pid!);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(existsSync(join(dir, "ran"))).toBe(false);
    held.abort();
    const code = await new Promise((resolve) => held.child.once("exit", resolve));
    expect(code).toBe(70);
    expect(existsSync(join(dir, "ran"))).toBe(false);

    const released = gatedSpawn(spawn, "sleep", ["30"], {});
    children.push(released.child);
    const identity = identityOf(released.child.pid!);
    released.release();
    await waitUntil(() => {
      const ps = spawnSync("ps", ["-o", "command=", "-p", String(released.child.pid)], {
        encoding: "utf8",
      });
      return ps.stdout.trim().startsWith("sleep");
    });
    expect(identityOf(released.child.pid!)).toBe(identity);
    expect(before).toBeTruthy();
  });

  it("a released gate does not keep the spawner alive", async () => {
    const worker = spawn(process.execPath, [WORKER, "gate-release"], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(worker);
    const pid = await printedPid(worker);
    const identity = identityOf(pid);
    const exited = await Promise.race([
      new Promise((resolve) => worker.once("exit", () => resolve(true))),
      new Promise((resolve) => setTimeout(() => resolve(false), 5000)),
    ]);
    expect(exited).toBe(true);
    // The released command runs on; it is a stand-in, stopped here by PID and start time.
    expect(processVerdict(pid, identity, processIdentity).state).toBe("alive");
    process.kill(pid, "SIGTERM");
  }, 10_000);

  it("a process whose spawner is killed before recording it exits without running", async () => {
    const dir = tempDir("clawtrate-gate-");
    const marker = join(dir, "ran");
    const worker = spawn(process.execPath, [WORKER, "gate-crash", marker], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(worker);
    const pid = await printedPid(worker);
    await waitUntil(() => processIdentity(pid).state === "exited");
    expect(existsSync(marker)).toBe(false);
  });
});

describe("this process looks itself up again when ps is slow, and never assumes (#582)", () => {
  /**
   * A `ps` that is too slow for the first `slow` tries, then answers. Which tries are slow is
   * counted, not timed: a slow try is a `ps` that never answers, run with a 300 ms limit, so it
   * times out however busy the machine is; the answering try is a `ps` that answers at once, run
   * with the tool's own limit, so a busy machine does not make it time out either.
   */
  function slowPs(slow: number): Identify {
    const timesOut = brokenPs("exec sleep 5", 300);
    const answers = brokenPs("echo 'S    Mon Nov 16 21:27:01 2026'");
    let tries = 0;
    return (pid) => (tries++ < slow ? timesOut : answers)(pid);
  }

  it("answers when a slow ps answers on a later try", () => {
    expect(ownIdentity(slowPs(2), 0)).toBe("2026-11-16T21:27:01Z");
  });

  it("throws with each lookup's reason when ps never answers in time", () => {
    expect(() => ownIdentity(slowPs(3), 0)).toThrow(
      new RegExp(
        `^could not determine this process's start time: ` +
          `could not run ps for pid ${process.pid}: .*ETIMEDOUT.*; .*; .*ETIMEDOUT`,
      ),
    );
  });

  it("asks a few times, and does not ask again when told it exited", () => {
    let asked = 0;
    const unknown: Identify = () => {
      asked += 1;
      return { state: "unknown", reason: "no answer" };
    };
    expect(() => ownIdentity(unknown, 0)).toThrow(
      "could not determine this process's start time: no answer; no answer; no answer",
    );
    expect(asked).toBe(3);
    asked = 0;
    const exited: Identify = () => {
      asked += 1;
      return { state: "exited", how: "absent" };
    };
    expect(() => ownIdentity(exited, 0)).toThrow(
      "could not determine this process's start time: it looked absent",
    );
    expect(asked).toBe(1);
  });
});
