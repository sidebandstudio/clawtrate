import { describe, expect, it } from "vitest";
import { onlyLogsNotEmpty } from "../src/setup/uninstall-output.ts";

const stateDir = "/state/.openclaw-clawtrate";
const profile = "clawtrate";

const logsError =
  "Failed to remove ~/.openclaw-clawtrate/logs: Error: ENOTEMPTY: directory not empty, rmdir '/state/.openclaw-clawtrate/logs'";
const stateSummary =
  "State cleanup failed: Failed to remove non-preserved OpenClaw state while ownership was held.";
const workspaceSummary =
  "Workspace cleanup blocked because state cleanup could not safely complete.";
const workspaceTip = "Tip: workspaces were preserved. Re-run with --workspace to remove them.";
const appendWarning =
  "[openclaw] log file append failed; records dropped; check that the path is a writable regular file; file=openclaw-clawtrate-2026-11-28.log";

// The lines OpenClaw 2026.11.10's uninstall printed when the hosted check failed on #993, with
// `--workspace`; without it, the workspace summary gives way to the tip that workspaces were kept.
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
  appendWarning,
  workspaceTip,
];
const raced = racedLines.join("\n");
const swap = (from: string, to: string) => racedLines.map((line) => (line === from ? to : line));
const matches = (lines: string[]) => onlyLogsNotEmpty(lines.join("\n"), stateDir, profile);

describe("F-514: what the removal retries", () => {
  it("retries the failure seen on #993 without --workspace, with or without the append warning or the tip", () => {
    expect(onlyLogsNotEmpty(raced, stateDir, profile)).toBe(true);
    expect(matches(racedLines.filter((line) => line !== appendWarning))).toBe(true);
    expect(matches(racedLines.filter((line) => line !== workspaceTip))).toBe(true);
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

  it("does not retry when the clean-up summary is missing or says something else, or names workspaces", () => {
    expect(matches(racedLines.filter((line) => line !== stateSummary))).toBe(false);
    for (const other of [
      "State cleanup failed: Failed to remove non-preserved OpenClaw state.",
      "State cleanup failed.",
    ])
      expect(matches(swap(stateSummary, other))).toBe(false);
    // Only `--workspace` prints it, and the removal never passes it.
    expect(matches([...racedLines, workspaceSummary])).toBe(false);
    expect(matches(swap(workspaceTip, `${workspaceTip} Or not.`))).toBe(false);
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
    expect(matches([stateSummary, workspaceTip])).toBe(false);
    expect(onlyLogsNotEmpty("", stateDir, profile)).toBe(false);
  });
});
