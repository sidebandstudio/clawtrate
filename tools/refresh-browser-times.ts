// Refresh the file weights from the list reporter of three passing merge groups.
// Count worker time, so files whose tests ran concurrently still get their full weight.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { median, specFiles, type Suite } from "./playwright-shard.ts";

const ROOT = join(import.meta.dirname, "..");
const ACTIONS = "repos/sidebandstudio/clawtrate/actions";
const suites = ["visual", "e2e-engine"] as const;
type Times = Map<string, number>;

export function stepTimes(suite: Suite, log: string): Times {
  const times: Times = new Map();
  let count = 0;
  for (const line of log.split(/\r?\n/)) {
    const hit =
      /Z\s+✓\s+\d+ \[chromium\] › (.+?\.spec\.ts):\d+:\d+ › .* \(([\d.]+)(ms|s|m)\)$/.exec(line);
    if (!hit) continue;
    const [, file, value, unit] = hit;
    const seconds = Number(value) * (unit === "ms" ? 0.001 : unit === "m" ? 60 : 1);
    if (!file?.startsWith(suite + "/") || !Number.isFinite(seconds))
      throw new Error("Unexpected Playwright result: " + line);
    times.set(file, (times.get(file) ?? 0) + seconds);
    count++;
  }
  const passed = /Z\s+(\d+) passed \(/.exec(log);
  if (!count || count !== Number(passed?.[1])) throw new Error("Incomplete Playwright timing log");
  return times;
}

/** Only whole suites, with the queue's usual light-scene selection. */
export function steps(entries: string[], suite: Suite) {
  const total = suite === "visual" ? 16 : 6;
  const pattern =
    suite === "visual"
      ? /^visual-linux \((\d+)\)\/\d+_Run pnpm visual --reporter=list,github \(twinless \1_16\)\.txt$/
      : /^e2e-engine \((\d+)\)\/\d+_Run pnpm e2eengine\.txt$/;
  const files = entries.filter((entry) => pattern.test(entry));
  const ids = new Set(files.map((file) => Number(pattern.exec(file)![1])));
  if (
    files.length !== total ||
    ids.size !== total ||
    Math.min(...ids) !== 1 ||
    Math.max(...ids) !== total
  )
    return [];
  return files;
}

export function runTimes(suite: Suite, logs: string[]) {
  // A retry includes time for a second attempt and its trace.
  if (!logs.length || logs.some((log) => /Z\s+\d+ flaky\b/.test(log))) return undefined;
  const times: Times = new Map();
  for (const log of logs) {
    for (const [file, time] of stepTimes(suite, log)) {
      if (times.has(file)) throw new Error("Spec on two runners: " + file);
      times.set(file, time);
    }
  }
  return times;
}

export function weights(files: string[], runs: Times[]) {
  const measured: Record<string, number> = {};
  for (const file of files.toSorted()) {
    const time = median(runs.map((run) => run.get(file)).filter((value) => value !== undefined));
    if (time !== undefined) measured[file] = Math.max(0.1, Math.round(time * 10) / 10);
  }
  if (!Object.keys(measured).length) throw new Error("No matching specs in the timing logs");
  return measured;
}

function refresh(archive: string) {
  const runs = execFileSync(
    "gh",
    [
      "api",
      ACTIONS + "/workflows/ci.yml/runs?event=merge_group&status=success&per_page=12",
      "--jq",
      ".workflow_runs[].id",
    ],
    { encoding: "utf8" },
  );
  const samples: Record<Suite, Times[]> = { visual: [], "e2e-engine": [] };
  const unzip = (...args: string[]) =>
    execFileSync("unzip", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  for (const id of runs.trim().split(/\s+/)) {
    if (!/^\d+$/.test(id)) throw new Error("Expected a workflow run number");
    writeFileSync(
      archive,
      execFileSync("gh", ["api", ACTIONS + "/runs/" + id + "/logs"], {
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
    const entries = unzip("-Z1", archive).split(/\r?\n/);
    for (const suite of suites) {
      if (samples[suite].length === 3) continue;
      const logs = steps(entries, suite).map((entry) => unzip("-p", archive, entry));
      const times = runTimes(suite, logs);
      if (!times) continue;
      samples[suite].push(times);
      console.log(id, suite, times.size, "specs");
    }
    if (suites.every((suite) => samples[suite].length === 3)) break;
  }
  // Check both inputs before replacing either file. A new spec uses its suite's median.
  const updates = suites.map((suite) => {
    if (samples[suite].length < 3) throw new Error("Need three complete runs of " + suite);
    return { suite, times: weights(specFiles(suite), samples[suite]) };
  });
  for (const { suite, times } of updates)
    writeFileSync(join(ROOT, suite, "durations.json"), JSON.stringify(times, null, 2) + "\n");
}

if (import.meta.main) {
  const dir = mkdtempSync(join(tmpdir(), "browser-times-"));
  try {
    refresh(join(dir, "logs.zip"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
