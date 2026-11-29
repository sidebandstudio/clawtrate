// The hosted install check's one retry of OpenClaw's uninstall. OpenClaw 2026.11.10's uninstall
// logs each "Removed …" line to the profile's own log file through a background queue, so one of
// its own appends can land in `<stateDir>/logs` while it removes that folder. It then fails with
// ENOTEMPTY. Only that failure, with exactly the lines it prints, is retried, and only once.

import { join } from "node:path";

/** What the check keeps of one uninstall run, as `spawnSync` returns it. */
export interface UninstallRun {
  status: number | null;
  signal: string | null;
  error?: Error | undefined;
  stdout: string;
  stderr: string;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether an uninstall's output is exactly the logs-folder failure: the `rmdir` ENOTEMPTY error on
 * `<stateDir>/logs` and the two clean-up summaries it causes, each once, at most one "log file
 * append failed" warning for this profile's log, and otherwise only the lines a normal uninstall
 * of a running gateway prints before it reaches that folder (from the hosted runs' job logs).
 */
export function onlyLogsNotEmpty(output: string, stateDir: string, profile: string): boolean {
  const shown = `~/.openclaw-${profile}`;
  const required = [
    `Failed to remove ${shown}/logs: Error: ENOTEMPTY: directory not empty, rmdir '${join(stateDir, "logs")}'`,
    "State cleanup failed: Failed to remove non-preserved OpenClaw state while ownership was held.",
    "Workspace cleanup blocked because state cleanup could not safely complete.",
  ];
  const appendFailed = new RegExp(
    `^\\[openclaw\\] log file append failed; records dropped; check that the path is a writable regular file; file=openclaw-${escape(profile)}-\\d{4}-\\d{2}-\\d{2}\\.log$`,
  );
  const ordinary = [
    new RegExp(`^Recommended first: openclaw --profile ${escape(profile)} backup create$`),
    new RegExp(`^Stopped LaunchAgent: gui/\\d+/ai\\.openclaw\\.${escape(profile)}$`),
    new RegExp(
      `^Moved LaunchAgent to Trash: /\\S.*/ai\\.openclaw\\.${escape(profile)}-\\d+\\.plist$`,
    ),
    new RegExp(`^Removed ${escape(shown)}/\\S.*$`),
  ];
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const count = (match: (line: string) => boolean) => lines.filter(match).length;
  return (
    required.every((want) => count((line) => line === want) === 1) &&
    count((line) => appendFailed.test(line)) <= 1 &&
    lines.every(
      (line) =>
        required.includes(line) ||
        appendFailed.test(line) ||
        ordinary.some((known) => known.test(line)),
    )
  );
}

/** A run that ended on its own with code 1 (not a timeout, a signal or a failed start). */
const exitedWithOne = (run: UninstallRun) =>
  run.status === 1 && run.signal === null && run.error === undefined;

/**
 * Runs the uninstall, and runs it once more only when the first run exited with code 1 and printed
 * exactly the logs-folder failure. The second run's result is final, whatever it is.
 */
export function uninstallWithOneRetry(
  uninstall: () => UninstallRun,
  stateDir: string,
  profile: string,
  say: (line: string) => void,
): { run: UninstallRun; retried: boolean } {
  const first = uninstall();
  if (
    !exitedWithOne(first) ||
    !onlyLogsNotEmpty(`${first.stdout}\n${first.stderr}`, stateDir, profile)
  )
    return { run: first, retried: false };
  say("the uninstall failed only on ENOTEMPTY for the profile's logs folder: retrying it once");
  return { run: uninstall(), retried: true };
}
