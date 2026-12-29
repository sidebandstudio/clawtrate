// The standalone Windows update check only. Keep these measurements separate
// from the exact sequence of file checks the screen test asserts.
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const phases = [
  "cleanup",
  "save-track",
  "save-attempt",
  "save-preference",
  "folders",
  "read-back",
] as const;
type Phase = (typeof phases)[number];
let sequence = 0;

/** One record per call, also while the call is still pending or the app has closed. */
export async function timePhase<T>(
  profile: string,
  phase: Phase,
  work: (file: string) => Promise<T>,
): Promise<T> {
  const file = join(profile, `update-phase-${Date.now()}-${process.pid}-${++sequence}`);
  try {
    writeFileSync(file, phase + "\n");
  } catch {
    // A diagnostic failure must still run the original operation once.
    return work("");
  }
  let outcome = "failed";
  const start = performance.now();
  try {
    const result = await work(file);
    outcome = "ok";
    return result;
  } finally {
    const ms = Math.round(performance.now() - start);
    try {
      appendFileSync(file, `\n${outcome} ${ms}\n`);
    } catch {
      // A missing end is reported as incomplete.
    }
  }
}

type Run<T> = (
  script: string,
  values: Record<string, string>,
  timeout: number,
  signal?: AbortSignal,
) => Promise<T>;

/** Only the two scripts used by the test app. The clocks at launch and at
 * script entry are the same machine's UTC clock. The stopwatch excludes the
 * marker writes, and includes Add-Type and the file or folder work. */
export function timePowerShell<T>(run: Run<T>): Run<T> {
  return (script, values, timeout, signal) => {
    const root = values.CLAWTRATE_PRIVATE_DIRECTORIES?.split("\n")[0];
    const path = values.CLAWTRATE_UPDATE_FILE;
    if (!root && !path) return run(script, values, timeout, signal);
    const profile = root ? dirname(root) : dirname(dirname(dirname(path!)));
    return timePhase(profile, root ? "folders" : "read-back", (file) => {
      if (!file) return run(script, values, timeout, signal);
      const timed = `try {
  $ctEntry = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  [IO.File]::AppendAllText($env:UPDATE_SCREEN_PHASE, "launch " + ($ctEntry - ${Date.now()}) + [Environment]::NewLine)
} catch {}
try { $ctWork = [Diagnostics.Stopwatch]::StartNew() } catch {}
try {
${script}
} finally {
  try {
    [IO.File]::AppendAllText($env:UPDATE_SCREEN_PHASE, "script " + $ctWork.ElapsedMilliseconds + [Environment]::NewLine)
  } catch {}
}`;
      return run(timed, { ...values, UPDATE_SCREEN_PHASE: file }, timeout, signal);
    });
  };
}

/** Only known labels and durations reach the log, even after a torn write. */
export function printPhases(profile: string, log: (line: string) => void = console.log) {
  try {
    for (const name of readdirSync(profile).sort()) {
      if (!/^update-phase-\d+-\d+-\d+$/.test(name)) continue;
      let text: string;
      try {
        text = readFileSync(join(profile, name), "utf8");
      } catch {
        continue;
      }
      const phase = phases.find((key) => text.startsWith(key + "\n"));
      if (!phase) continue;
      const end = /^(ok|failed) (\d{1,10})\r?\n/m.exec(text);
      const outcome = end?.[1] ?? "incomplete";
      if (phase === "folders" || phase === "read-back") {
        const launch = /^launch (\d{1,10})\r?\n/m.exec(text)?.[1];
        const script = /^script (\d{1,10})\r?\n/m.exec(text)?.[1];
        const missing = outcome === "failed" ? "?ms incomplete (failed)" : "?ms incomplete";
        log(`Update timing ${phase}-launch ${launch ? launch + "ms ok" : "?ms incomplete"}`);
        log(`Update timing ${phase}-script ${script ? script + "ms " + outcome : missing}`);
      } else {
        log(`Update timing ${phase} ${end?.[2] ?? "?"}ms ${outcome}`);
      }
    }
  } catch {
    // A missing profile or unreadable timing must not hide the test result.
  }
}
