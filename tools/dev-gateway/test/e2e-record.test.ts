// The end-to-end run record and the recovery of interrupted runs (e2e/run-record.ts).
// Runners and preview hosts are `sleep` stand-ins; instance resets are recorded,
// never run. Every folder is created here and removed here.
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  cleanUp,
  defaultLogsDir,
  INSTANCE_SUFFIXES,
  pruneRunOutputs,
  readRecord,
  recordPath,
  recordSuccessor,
  recoverDeadRuns,
  resolvedRunDir,
  saveInstanceLogs,
  saveRecord,
  successorAtCleanUp,
  TEMP_PREFIX,
  type RunRecord,
} from "../../../e2e/run-record.ts";
import { runDirFor } from "../src/instance.ts";
import {
  newRunId,
  processIdentity,
  processState,
  psIdentity,
  type Identify,
} from "../src/state-guard.ts";
import { children, deadProcess, liveProcess, stopChildren, tempDir } from "./fixtures.ts";

const made: string[] = [];
afterAll(() => {
  stopChildren();
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const own = (dir: string) => (made.push(dir), dir);

/** A record as a run leaves it: its instances, temporary folders and host. */
function aRun(runner: { pid: number; identity: string }, host: RunRecord["host"] = null) {
  const records = own(tempDir("clawtrate-records-"));
  const run = "aabbccdd";
  const record: RunRecord = {
    run,
    runner,
    instances: [
      { name: `e2e-${run}-other`, runId: newRunId() },
      { name: `e2e-${run}`, runId: newRunId() },
    ],
    host,
    dirs: [
      own(mkdtempSync(join(tmpdir(), TEMP_PREFIX))),
      own(mkdtempSync(join(tmpdir(), TEMP_PREFIX))),
    ],
  };
  saveRecord(records, record);
  const resets: string[] = [];
  const lines: string[] = [];
  return {
    records,
    record,
    resets,
    lines,
    reset: (name: string, runId: string) => void resets.push(`${name} ${runId}`),
    log: (line: string) => void lines.push(line),
    kept: () => existsSync(recordPath(records, run)) && record.dirs.every((d) => existsSync(d)),
    gone: () => !existsSync(recordPath(records, run)) && record.dirs.every((d) => !existsSync(d)),
  };
}

/** A process lookup whose `ps` misbehaves as `script` says. */
function brokenPs(script: string): Identify {
  const dir = own(tempDir("clawtrate-ps-"));
  writeFileSync(join(dir, "ps"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, "ps"), 0o755);
  return psIdentity([join(dir, "ps")]);
}

/**
 * A stand-in process that ignores SIGTERM, returned once its trap is in place:
 * it says so on its output only after `trap`, since being alive is not that.
 */
async function ignoringSigterm() {
  const stubborn = spawn("/bin/sh", ["-c", "trap '' TERM; echo ready; while :; do sleep 1; done"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  children.push(stubborn);
  await new Promise<void>((resolve, reject) => {
    let said = "";
    stubborn.stdout!.on("data", (chunk: Buffer) => {
      said += chunk.toString("utf8");
      if (said.includes("ready\n")) resolve();
    });
    stubborn.once("exit", () => reject(new Error("stand-in exited before its trap")));
  });
  const found = processIdentity(stubborn.pid!);
  if (found.state !== "alive") throw new Error("stand-in did not start");
  return { stubborn, found };
}

describe("recovering interrupted end-to-end runs (B2)", () => {
  it("leaves a run whose runner is alive alone, with its record and folders", () => {
    const run = aRun(liveProcess());
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(run.kept()).toBe(true);
    expect(run.resets).toEqual([]);
  });

  for (const [what, script] of [
    ["ps exits with an error", "exit 2"],
    ["ps prints something unreadable", "echo '???'"],
    ["ps prints an error message", "echo 'ERROR permission denied'"],
  ] as const) {
    it(`leaves a live run alone when ${what}, and says so`, () => {
      const run = aRun(liveProcess());
      recoverDeadRuns(run.records, run.reset, run.log, brokenPs(script));
      expect(run.kept()).toBe(true);
      expect(run.resets).toEqual([]);
      expect(run.lines.join("\n")).toMatch(
        /Left end-to-end run aabbccdd alone: could not determine whether it is still running/,
      );
    });
  }

  it("cleans up a run whose runner is proven gone: host first, then its instances, folders and record", () => {
    const host = liveProcess();
    const run = aRun(deadProcess(), host);
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(processState(host.pid, host.identity, processIdentity)).toBe("dead");
    expect(run.gone()).toBe(true);
    // Each instance by its name and the run id this run gave it, the run's own first.
    expect(run.resets).toEqual(
      [...run.record.instances].reverse().map(({ name, runId }) => `${name} ${runId}`),
    );
  });

  it("keeps the folders and the record when the host's state cannot be determined", () => {
    const host = liveProcess();
    const run = aRun(deadProcess(), host);
    const identify: Identify = (pid) =>
      pid === host.pid ? { state: "unknown", reason: "ps failed" } : processIdentity(pid);
    recoverDeadRuns(run.records, run.reset, run.log, identify);
    expect(run.kept()).toBe(true);
    expect(processState(host.pid, host.identity, processIdentity)).toBe("alive");
    expect(run.lines.join("\n")).toMatch(/could not determine whether the preview host/);
  });

  it("keeps the folders and the record while the host has not exited", async () => {
    const { stubborn, found } = await ignoringSigterm();
    const run = aRun(deadProcess(), { pid: stubborn.pid!, identity: found.identity });
    const problems = cleanUp(run.records, run.record, run.reset, processIdentity, 300);
    expect(problems.join("\n")).toMatch(/did not exit after SIGTERM; its folders are kept/);
    expect(run.kept()).toBe(true);
    stubborn.kill("SIGKILL");
  });

  it("stops a newer build a test recorded on the run, before removing its folders", () => {
    const host = liveProcess();
    const successor = liveProcess();
    const run = aRun(deadProcess(), host);
    // Refused, as the runner is gone, but kept in the record for the run's cleanup.
    expect(() => recordSuccessor(recordPath(run.records, run.record.run), successor)).toThrow(
      /cleanup has started/,
    );
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(processState(successor.pid, successor.identity, processIdentity)).toBe("dead");
    expect(processState(host.pid, host.identity, processIdentity)).toBe("dead");
    expect(run.gone()).toBe(true);
  });

  it("refuses a newer build recorded once the run's cleanup has started, and leaves it in the record for that cleanup", () => {
    const run = aRun(liveProcess());
    const path = recordPath(run.records, run.record.run);
    expect(successorAtCleanUp(path, run.record.runner)).toBeUndefined();
    const late = liveProcess();
    expect(() => recordSuccessor(path, late)).toThrow(/cleanup has started/);
    expect(readRecord(path)?.successor).toEqual(late);
  });

  it("still refuses a newer build whose test read the record before a cleanup that has since finished", () => {
    const run = aRun(liveProcess());
    const path = recordPath(run.records, run.record.run);
    // The worker has read the record; the runner's cleanup then runs to the end.
    expect(successorAtCleanUp(path, run.record.runner)).toBeUndefined();
    expect(cleanUp(run.records, run.record, run.reset)).toEqual([]);
    expect(existsSync(path)).toBe(false);
    // The worker's save puts the record it read back, and its check must still see the cleanup.
    saveRecord(run.records, run.record);
    expect(() => recordSuccessor(path, liveProcess())).toThrow(/cleanup has started/);
  });

  it("still refuses a newer build whose test read the record before a later run removed the cleanup's mark", () => {
    // The worker has read the record; the runner cleans up and exits, and a later run
    // removes the mark once that runner is proven gone.
    const run = aRun(deadProcess());
    const path = recordPath(run.records, run.record.run);
    expect(successorAtCleanUp(path, run.record.runner)).toBeUndefined();
    expect(cleanUp(run.records, run.record, run.reset)).toEqual([]);
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(existsSync(`${path}.closing`)).toBe(false);
    // The worker's save puts the record it read back, and its check must still refuse.
    saveRecord(run.records, run.record);
    expect(() => recordSuccessor(path, liveProcess())).toThrow(/cleanup has started/);
  });

  it("names the runner in a cleanup mark written after the record was removed, so a later run can remove it", () => {
    const run = aRun(deadProcess());
    const path = recordPath(run.records, run.record.run);
    rmSync(path);
    expect(successorAtCleanUp(path, run.record.runner)).toBeUndefined();
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(existsSync(`${path}.closing`)).toBe(false);
  });

  it("removes a finished run's cleanup mark once its runner is proven gone, and keeps a live runner's", () => {
    const records = own(tempDir("clawtrate-records-"));
    for (const [run, runner] of [
      ["0000000a", deadProcess()],
      ["0000000b", liveProcess()],
    ] as const) {
      const record: RunRecord = { run, runner, instances: [], host: null, dirs: [] };
      saveRecord(records, record);
      successorAtCleanUp(recordPath(records, run), runner);
      expect(cleanUp(records, record, () => undefined)).toEqual([]);
    }
    recoverDeadRuns(
      records,
      () => undefined,
      () => undefined,
    );
    expect(existsSync(`${recordPath(records, "0000000a")}.closing`)).toBe(false);
    expect(existsSync(`${recordPath(records, "0000000b")}.closing`)).toBe(true);
  });

  it("gives the run's cleanup the newer build a test recorded before it started", () => {
    const run = aRun(liveProcess());
    const path = recordPath(run.records, run.record.run);
    const successor = liveProcess();
    recordSuccessor(path, successor);
    expect(successorAtCleanUp(path, run.record.runner)).toEqual(successor);
    const problems = cleanUp(run.records, { ...run.record, successor }, run.reset);
    expect(problems).toEqual([]);
    expect(processState(successor.pid, successor.identity, processIdentity)).toBe("dead");
  });

  it("keeps the folders while the newer build has not exited, and says which process it is", async () => {
    const { stubborn, found } = await ignoringSigterm();
    const run = aRun(deadProcess());
    run.record.successor = { pid: stubborn.pid!, identity: found.identity };
    saveRecord(run.records, run.record);
    expect(readRecord(recordPath(run.records, run.record.run))?.successor).toEqual(
      run.record.successor,
    );
    const problems = cleanUp(run.records, run.record, run.reset, processIdentity, 300);
    expect(problems.join("\n")).toMatch(
      /the newer build \(pid \d+\) did not exit after SIGTERM; its folders are kept/,
    );
    expect(run.kept()).toBe(true);
    stubborn.kill("SIGKILL");
  });

  it("removes the folders of a run whose host was pending: a gated host never ran", () => {
    const run = aRun(deadProcess());
    run.record.hostPending = true;
    saveRecord(run.records, run.record);
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(run.gone()).toBe(true);
  });

  it("recovers the setup checks' own instance, named for its run", () => {
    const run = aRun(deadProcess());
    run.record.instances.push({ name: `e2e-${run.record.run}-setup`, runId: newRunId() });
    saveRecord(run.records, run.record);
    expect(readRecord(recordPath(run.records, run.record.run))?.instances).toContainEqual(
      expect.objectContaining({ name: `e2e-${run.record.run}-setup` }),
    );
  });

  it("recovers the bot voice check's own instance, and resets it with the rest", () => {
    const run = aRun(deadProcess());
    run.record.instances.push({ name: `e2e-${run.record.run}-voice`, runId: newRunId() });
    saveRecord(run.records, run.record);
    expect(readRecord(recordPath(run.records, run.record.run))?.instances).toContainEqual(
      expect.objectContaining({ name: `e2e-${run.record.run}-voice` }),
    );
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(run.resets).toContainEqual(expect.stringContaining(`e2e-${run.record.run}-voice`));
  });

  it("recovers the skill notes check's own instance: stops its host, removes its folders and record, and resets it", () => {
    const host = liveProcess();
    const run = aRun(deadProcess(), host);
    run.record.instances.push({ name: `e2e-${run.record.run}-skills`, runId: newRunId() });
    saveRecord(run.records, run.record);
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(processState(host.pid, host.identity, processIdentity)).toBe("dead");
    expect(run.gone()).toBe(true);
    expect(run.resets).toContainEqual(expect.stringContaining(`e2e-${run.record.run}-skills`));
  });

  it("recovers every instance a spec or the set-up names for its run", () => {
    const named = new Set<string>();
    for (const dir of ["e2e", "e2e-engine"].map((name) =>
      join(import.meta.dirname, "../../..", name),
    ))
      for (const file of readdirSync(dir).filter((name) => name.endsWith(".ts")))
        for (const [, suffix] of readFileSync(join(dir, file), "utf8").matchAll(
          /`e2e-\$\{(?:record\.run|run|RUN)\}(-[a-z]+)?`/g,
        ))
          named.add(suffix ?? "");
    expect([...named].sort()).toEqual([...INSTANCE_SUFFIXES].sort());
    const run = aRun(deadProcess());
    for (const suffix of named)
      run.record.instances.push({ name: `e2e-${run.record.run}${suffix}`, runId: newRunId() });
    saveRecord(run.records, run.record);
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(run.gone()).toBe(true);
    for (const suffix of named)
      expect(run.resets).toContainEqual(expect.stringContaining(`e2e-${run.record.run}${suffix} `));
  });

  it("resets an instance in the home it was started in, before that home is removed", () => {
    const run = aRun(deadProcess());
    const home = run.record.dirs[0]!;
    run.record.instances.push({ name: `e2e-${run.record.run}-path`, runId: newRunId(), home });
    saveRecord(run.records, run.record);
    const seen: string[] = [];
    const reset = (name: string, _runId: string, at?: string) =>
      void seen.push(`${name} ${at ?? "(own home)"} ${at !== undefined && existsSync(at)}`);
    recoverDeadRuns(run.records, reset, run.log);
    expect(seen).toEqual([
      `e2e-${run.record.run}-path ${home} true`,
      `e2e-${run.record.run} (own home) false`,
      `e2e-${run.record.run}-other (own home) false`,
    ]);
    expect(run.gone()).toBe(true);
  });

  it("keeps the folders and the record when a reset fails, so the next run tries again", () => {
    const run = aRun(deadProcess());
    const problems = cleanUp(run.records, run.record, (name) => {
      if (name.endsWith("-other")) throw new Error("still running");
    });
    expect(problems).toEqual([`reset e2e-${run.record.run}-other: Error: still running`]);
    expect(run.kept()).toBe(true);
  });

  it("leaves alone a record whose instance names a home that isn't one of the run's folders", () => {
    const run = aRun(deadProcess());
    const elsewhere = own(tempDir("clawtrate-home-"));
    run.record.instances.push({
      name: `e2e-${run.record.run}-path`,
      runId: newRunId(),
      home: elsewhere,
    });
    saveRecord(run.records, run.record);
    expect(readRecord(recordPath(run.records, run.record.run))).toBeNull();
    run.record.dirs.push(elsewhere);
    saveRecord(run.records, run.record);
    // One of its folders, but not a run's temporary folder.
    expect(readRecord(recordPath(run.records, run.record.run))).toBeNull();
  });

  it("leaves alone a record whose instance's home is a link out of the run's temporary folder", () => {
    const run = aRun(deadProcess());
    const elsewhere = own(tempDir("clawtrate-elsewhere-"));
    // Named as a run's folder, directly in the temporary folder, but leading elsewhere.
    const link = own(join(tmpdir(), `${TEMP_PREFIX}link-${process.pid}`));
    symlinkSync(elsewhere, link);
    run.record.dirs.push(link);
    run.record.instances.push({
      name: `e2e-${run.record.run}-path`,
      runId: newRunId(),
      home: link,
    });
    saveRecord(run.records, run.record);
    expect(readRecord(recordPath(run.records, run.record.run))).toBeNull();
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(run.resets).toEqual([]);
    expect(existsSync(elsewhere)).toBe(true);
  });

  it("reads a record's homes in the temporary folder its run had, whatever TMPDIR the next run has", () => {
    const saved = process.env.TMPDIR;
    const [first, next] = [own(tempDir("clawtrate-tmp-a-")), own(tempDir("clawtrate-tmp-b-"))];
    try {
      process.env.TMPDIR = first;
      const run = aRun(deadProcess());
      const home = run.record.dirs[0]!;
      run.record.instances.push({ name: `e2e-${run.record.run}-path`, runId: newRunId(), home });
      saveRecord(run.records, run.record);
      const path = recordPath(run.records, run.record.run);
      // The same TMPDIR, then another: the record is read, and its home is reset and removed.
      expect(readRecord(path)?.tmp).toBe(first);
      process.env.TMPDIR = next;
      expect(readRecord(path)?.instances.at(-1)?.home).toBe(home);
      const seen: string[] = [];
      recoverDeadRuns(run.records, (name, _id, at) => void seen.push(`${name} ${at}`), run.log);
      expect(seen[0]).toBe(`e2e-${run.record.run}-path ${home}`);
      expect(run.gone()).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
  });

  it("removes a resolved folder of a run whose temporary folder is reached through a link (#1401, 13)", () => {
    const saved = process.env.TMPDIR;
    const real = own(tempDir("clawtrate-tmp-real-"));
    const link = own(join(tempDir("clawtrate-tmp-linked-"), "tmp"));
    symlinkSync(real, link);
    try {
      process.env.TMPDIR = link;
      const run = aRun(deadProcess());
      const dir = resolvedRunDir(run.record);
      run.record.dirs.push(dir);
      saveRecord(run.records, run.record);
      expect(dir.startsWith(realpathSync(real))).toBe(true);
      expect(cleanUp(run.records, run.record, () => undefined)).toEqual([]);
      expect(existsSync(dir)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
  });

  it("leaves alone a record whose temporary folder is not one", () => {
    const run = aRun(deadProcess());
    const path = recordPath(run.records, run.record.run);
    const open = own(tempDir("clawtrate-open-"));
    chmodSync(open, 0o755);
    for (const tmp of [open, homedir(), "relative/tmp", join(open, "missing")]) {
      saveRecord(run.records, { ...run.record, tmp });
      expect(readRecord(path), tmp).toBeNull();
    }
    saveRecord(run.records, { ...run.record, tmp: realpathSync(tmpdir()) });
    expect(readRecord(path)).not.toBeNull();
  });

  it("leaves alone a record that names instances other than its run's own", () => {
    const run = aRun(deadProcess());
    run.record.instances.push({ name: "review", runId: newRunId() });
    saveRecord(run.records, run.record);
    expect(readRecord(recordPath(run.records, run.record.run))).toBeNull();
    recoverDeadRuns(run.records, run.reset, run.log);
    expect(run.kept()).toBe(true);
    expect(run.resets).toEqual([]);
    expect(run.lines.join("\n")).toMatch(/not a run record this version wrote/);
  });
});

describe("the output earlier runs left in test-results (#866)", () => {
  const NOW = Date.UTC(2026, 10, 27, 12, 0);
  const hoursAgo = (hours: number) => new Date(NOW - hours * 60 * 60 * 1000);
  function results(): {
    dir: string;
    run: (name: string, status: string | null, hours: number) => void;
  } {
    const dir = tempDir("clawtrate-results-");
    return {
      dir,
      run(name, status, hours) {
        mkdirSync(join(dir, name, "trace"), { recursive: true });
        if (status !== null) {
          const last = join(dir, name, ".last-run.json");
          writeFileSync(last, JSON.stringify({ status, failedTests: [] }));
          utimesSync(last, hoursAgo(hours), hoursAgo(hours));
        }
        utimesSync(join(dir, name), hoursAgo(hours), hoursAgo(hours));
      },
    };
  }

  it("removes the runs that passed, and keeps a day of the others and the newest failure", () => {
    const { dir, run } = results();
    run("00000001", "failed", 50); // an older failure, more than a day old
    run("00000002", "failed", 30); // the newest failure, kept whatever its age
    run("00000003", "passed", 20);
    run("00000004", "failed", 2); // less than a day old
    run("00000005", "timedOut", 1);
    run("00000006", "passed", 0.5);
    run("00000007", null, 0.1); // still going in another terminal
    run("00000008", null, 30); // killed more than a day ago
    // This run's own, and other configurations' folders.
    mkdirSync(join(dir, "aabbccdd"));
    mkdirSync(join(dir, "visual"));
    mkdirSync(join(dir, "packaged-00000009"));
    pruneRunOutputs(dir, "aabbccdd", NOW);
    expect(readdirSync(dir).sort()).toEqual([
      "00000004",
      "00000005",
      "00000007",
      "aabbccdd",
      "packaged-00000009",
      "visual",
    ]);
  });

  it("keeps a failure older than a day when a rerun after it was interrupted", () => {
    const { dir, run } = results();
    run("00000001", "failed", 26);
    run("00000002", "interrupted", 25);
    run("00000003", "interrupted", 0.2);
    pruneRunOutputs(dir, "aabbccdd", NOW);
    expect(readdirSync(dir).sort()).toEqual(["00000001", "00000003"]);
  });

  it("keeps every failure from the last day when a second run starts", () => {
    const { dir, run } = results();
    run("00000001", "failed", 3);
    run("00000002", "failed", 1);
    pruneRunOutputs(dir, "aabbccdd", NOW);
    expect(readdirSync(dir).sort()).toEqual(["00000001", "00000002"]);
  });

  it("passes over a run folder that is gone by the time it is read", () => {
    // What a second run starting in the same checkout sees when the first has just removed it.
    const { dir, run } = results();
    run("00000001", "passed", 2);
    symlinkSync(join(dir, "nowhere"), join(dir, "00000002"));
    expect(() => pruneRunOutputs(dir, "aabbccdd", NOW)).not.toThrow();
    expect(readdirSync(dir)).toEqual(["00000002"]);
  });

  it("does nothing before the first run", () => {
    expect(() =>
      pruneRunOutputs(join(tempDir("clawtrate-results-"), "none"), "aabbccdd", NOW),
    ).not.toThrow();
  });
});

describe("saving development gateway logs before teardown removes them (#1969)", () => {
  it("copies each instance's gateway and provider logs before reset deletes them, redacting its token", () => {
    const run = aRun(deadProcess());
    const runRoot = own(tempDir("clawtrate-runroot-"));
    const logsDir = own(tempDir("clawtrate-logs-"));
    for (const { name, runId } of run.record.instances) {
      const token = `tok-${name}-secret`;
      const runDir = runDirFor(name, runRoot);
      mkdirSync(runDir, { recursive: true });
      writeFileSync(join(runDir, "connection.json"), JSON.stringify({ runId, token }));
      writeFileSync(
        join(runDir, "gateway.log"),
        `[reload] config hot reload applied (agents.entries.bot)\nauth=${token}\n`,
      );
      writeFileSync(join(runDir, "provider.log"), `completion last=user:"${token}"\n`);
    }

    const problems = cleanUp(
      run.records,
      run.record,
      (name, runId) => {
        run.reset(name, runId);
        // Matches `dev-gateway reset`, which removes the named instance's run folder.
        rmSync(runDirFor(name, runRoot), { recursive: true, force: true });
      },
      processIdentity,
      10_000,
      { logsDir, runRoot },
    );

    expect(problems).toEqual([]);
    expect(run.gone()).toBe(true);
    for (const { name } of run.record.instances) {
      expect(existsSync(runDirFor(name, runRoot))).toBe(false);
      expect(readFileSync(join(logsDir, name, "gateway.log"), "utf8")).toBe(
        "[reload] config hot reload applied (agents.entries.bot)\nauth=[redacted]\n",
      );
      expect(readFileSync(join(logsDir, name, "provider.log"), "utf8")).toBe(
        'completion last=user:"[redacted]"\n',
      );
    }
  });

  it("skips instances whose run id differs or whose token is missing, and tolerates a missing provider log", () => {
    const runRoot = own(tempDir("clawtrate-runroot-"));
    const output = own(tempDir("clawtrate-logs-"));
    const instance = "e2e-aabbccdd";
    const runDir = runDirFor(instance, runRoot);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, "gateway.log"), "[reload] config source revision 1 accepted\n");

    const mismatch = join(output, "mismatch");
    writeFileSync(
      join(runDir, "connection.json"),
      JSON.stringify({ runId: "other-run", token: "tok-1" }),
    );
    saveInstanceLogs(instance, "this-run", mismatch, runRoot);
    expect(existsSync(mismatch)).toBe(false);

    const noToken = join(output, "no-token");
    writeFileSync(join(runDir, "connection.json"), JSON.stringify({ runId: "this-run" }));
    saveInstanceLogs(instance, "this-run", noToken, runRoot);
    expect(existsSync(noToken)).toBe(false);

    const matched = join(output, "matched");
    writeFileSync(
      join(runDir, "connection.json"),
      JSON.stringify({ runId: "this-run", token: "tok-1" }),
    );
    saveInstanceLogs(instance, "this-run", matched, runRoot);
    expect(readFileSync(join(matched, "gateway.log"), "utf8")).toBe(
      "[reload] config source revision 1 accepted\n",
    );
    expect(existsSync(join(matched, "provider.log"))).toBe(false);
  });

  it("still resets and removes the run when saving logs fails", () => {
    const run = aRun(deadProcess());
    const runRoot = own(tempDir("clawtrate-runroot-"));
    const blocker = join(own(tempDir("clawtrate-logs-")), "not-a-dir");
    writeFileSync(blocker, "file");
    for (const { name, runId } of run.record.instances) {
      const runDir = runDirFor(name, runRoot);
      mkdirSync(runDir, { recursive: true });
      writeFileSync(join(runDir, "connection.json"), JSON.stringify({ runId, token: "tok-1" }));
      writeFileSync(join(runDir, "gateway.log"), "[gateway] ready\n");
    }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const problems = cleanUp(run.records, run.record, run.reset, processIdentity, 10_000, {
        logsDir: blocker,
        runRoot,
      });
      expect(problems).toEqual([]);
      expect(run.gone()).toBe(true);
      expect(run.resets).toHaveLength(run.record.instances.length);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("places a run's logs under test-results/<run>/logs only for a valid run id", () => {
    const expected = join(import.meta.dirname, "../../../test-results/aabbccdd/logs");
    expect(defaultLogsDir({ CLAWTRATE_E2E_RUN: "aabbccdd" })).toBe(expected);
    expect(defaultLogsDir({})).toBeNull();
    expect(defaultLogsDir({ CLAWTRATE_E2E_RUN: "../escape" })).toBeNull();
  });
});
