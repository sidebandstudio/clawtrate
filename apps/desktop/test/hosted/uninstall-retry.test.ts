import { describe, expect, it } from "vitest";
import { onlyLogsNotEmpty, uninstallWithOneRetry, type UninstallRun } from "./uninstall-retry.ts";

const stateDir = "/state/.openclaw-clawtrate";
const profile = "clawtrate";

const logsError =
  "Failed to remove ~/.openclaw-clawtrate/logs: Error: ENOTEMPTY: directory not empty, rmdir '/state/.openclaw-clawtrate/logs'";
const stateSummary =
  "State cleanup failed: Failed to remove non-preserved OpenClaw state while ownership was held.";
const workspaceSummary =
  "Workspace cleanup blocked because state cleanup could not safely complete.";
const appendWarning =
  "[openclaw] log file append failed; records dropped; check that the path is a writable regular file; file=openclaw-clawtrate-2026-11-28.log";

// The lines OpenClaw 2026.11.10's uninstall printed when the hosted check failed on #993.
const racedLines = [
  "Recommended first: openclaw --profile clawtrate backup create",
  "Stopped LaunchAgent: gui/501/ai.openclaw.clawtrate",
  "Moved LaunchAgent to Trash: /state/.Trash/ai.openclaw.clawtrate-1795870323857.plist",
  "Removed ~/.openclaw-clawtrate/.clawtrate-owner.json",
  "Removed ~/.openclaw-clawtrate/agents",
  "Removed ~/.openclaw-clawtrate/client",
  "Removed ~/.openclaw-clawtrate/config-journal-fingerprint.key",
  "Removed ~/.openclaw-clawtrate/control",
  logsError,
  stateSummary,
  workspaceSummary,
  appendWarning,
];
const raced = racedLines.join("\n");
const swap = (from: string, to: string) => racedLines.map((line) => (line === from ? to : line));
const matches = (lines: string[]) => onlyLogsNotEmpty(lines.join("\n"), stateDir, profile);

describe("what the hosted uninstall retries", () => {
  it("retries the failure seen on #993, with or without the append warning", () => {
    expect(onlyLogsNotEmpty(raced, stateDir, profile)).toBe(true);
    expect(matches(racedLines.filter((line) => line !== appendWarning))).toBe(true);
  });

  it("does not retry another profile's logs folder or another profile's log warning", () => {
    expect(onlyLogsNotEmpty(raced, "/state/.openclaw", profile)).toBe(false);
    expect(
      matches(swap(appendWarning, appendWarning.replace("openclaw-clawtrate-", "openclaw-"))),
    ).toBe(false);
    expect(
      matches(
        swap(
          appendWarning,
          appendWarning.replace("openclaw-clawtrate-", "openclaw-clawtrate-dev-"),
        ),
      ),
    ).toBe(false);
  });

  it("does not retry the same folder failing with another errno or operation", () => {
    for (const other of [
      logsError.replace("ENOTEMPTY: directory not empty", "EBUSY: resource busy or locked"),
      logsError.replace("ENOTEMPTY: directory not empty", "EACCES: permission denied"),
      logsError.replace("rmdir", "unlink"),
      logsError.replace("Error: ENOTEMPTY: directory not empty, rmdir", "rmdir"),
    ])
      expect(matches(swap(logsError, other))).toBe(false);
  });

  it("does not retry when a clean-up summary is missing or says something else", () => {
    expect(matches(racedLines.filter((line) => line !== stateSummary))).toBe(false);
    expect(matches(racedLines.filter((line) => line !== workspaceSummary))).toBe(false);
    for (const other of [
      "Workspace cleanup blocked because state cleanup could not safely complete. Remove it by hand.",
      "Workspace cleanup failed because state cleanup could not safely complete.",
      "Workspace cleanup blocked.",
    ])
      expect(matches(swap(workspaceSummary, other))).toBe(false);
  });

  it("does not retry when anything unexpected is printed too", () => {
    for (const other of [
      "Cleanup aborted.",
      "Failed to remove ~/.openclaw-clawtrate/agents: Error: EACCES: permission denied",
      "Gateway uninstall failed: launchctl bootout failed. Run `openclaw gateway status --deep` for the service state.",
      "Gateway service not loaded.",
      logsError,
      stateSummary,
      appendWarning,
    ])
      expect(onlyLogsNotEmpty(`${raced}\n${other}`, stateDir, profile)).toBe(false);
  });

  it("does not retry output without the logs error", () => {
    expect(matches([stateSummary, workspaceSummary])).toBe(false);
    expect(onlyLogsNotEmpty("", stateDir, profile)).toBe(false);
  });
});

describe("the hosted uninstall's one retry", () => {
  const failed: UninstallRun = { status: 1, signal: null, stdout: raced, stderr: "" };
  const passed: UninstallRun = { status: 0, signal: null, stdout: "Removed contents", stderr: "" };
  /** A stand-in uninstall that returns the given results in order and counts its calls. */
  const standIn = (...results: UninstallRun[]) => {
    const calls = { count: 0 };
    const uninstall = () => results[calls.count++]!;
    return { uninstall, calls };
  };
  const said: string[] = [];
  const say = (line: string) => said.push(line);

  it("retries the exact failure once and passes when the retry does", () => {
    const { uninstall, calls } = standIn(failed, passed);
    const outcome = uninstallWithOneRetry(uninstall, stateDir, profile, say);
    expect(outcome).toEqual({ run: passed, retried: true });
    expect(calls.count).toBe(2);
  });

  it("finds the failure's lines on either stream", () => {
    const { uninstall, calls } = standIn(
      {
        status: 1,
        signal: null,
        stdout: racedLines.slice(0, 8).join("\n"),
        stderr: racedLines.slice(8).join("\n"),
      },
      passed,
    );
    expect(uninstallWithOneRetry(uninstall, stateDir, profile, say).run).toBe(passed);
    expect(calls.count).toBe(2);
  });

  it("does not retry a timeout or a signal that carries the matching text", () => {
    const timedOut: UninstallRun = {
      status: null,
      signal: "SIGTERM",
      error: Object.assign(new Error("spawnSync openclaw ETIMEDOUT"), { code: "ETIMEDOUT" }),
      stdout: raced,
      stderr: "",
    };
    for (const run of [timedOut, { ...failed, status: null, signal: "SIGKILL" }]) {
      const { uninstall, calls } = standIn(run, passed);
      const outcome = uninstallWithOneRetry(uninstall, stateDir, profile, say);
      expect(outcome).toEqual({ run, retried: false });
      expect(calls.count).toBe(1);
    }
  });

  it("does not retry another exit code or a failed start with the matching text", () => {
    for (const run of [
      { ...failed, status: 2 },
      { ...failed, error: new Error("spawnSync openclaw EPIPE") },
    ]) {
      const { uninstall, calls } = standIn(run, passed);
      expect(uninstallWithOneRetry(uninstall, stateDir, profile, say).retried).toBe(false);
      expect(calls.count).toBe(1);
    }
  });

  it("fails when the retry fails, and does not retry a second time", () => {
    const { uninstall, calls } = standIn(failed, failed, passed);
    const outcome = uninstallWithOneRetry(uninstall, stateDir, profile, say);
    expect(outcome.retried).toBe(true);
    expect(outcome.run.status).toBe(1);
    expect(calls.count).toBe(2);
  });

  it("does not retry any other failure", () => {
    const other: UninstallRun = {
      status: 1,
      signal: null,
      stdout: `${raced}\nCleanup aborted.`,
      stderr: "",
    };
    const { uninstall, calls } = standIn(other, passed);
    expect(uninstallWithOneRetry(uninstall, stateDir, profile, say)).toEqual({
      run: other,
      retried: false,
    });
    expect(calls.count).toBe(1);
  });

  it("does not retry a passing uninstall", () => {
    const { uninstall, calls } = standIn(passed, passed);
    expect(uninstallWithOneRetry(uninstall, stateDir, profile, say).retried).toBe(false);
    expect(calls.count).toBe(1);
  });
});
