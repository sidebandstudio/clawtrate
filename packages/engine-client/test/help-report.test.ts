import { helpReport, type HelpCheck } from "@clawtrate/core";
import type { HelpAnswer } from "@clawtrate/engine/wire";
import { expect, it } from "vitest";
import { engineCheck, engineHelpChecks, olderEngineCheck } from "../src/commands/help.ts";

const privateText = "Private Willow /Volumes/Private/Willow user@example.test 192.0.2.1";
const viewer = { computer: privateText, manage: true, owner: true };
const info = { version: "0.2.255", macOSVersion: "15.6" };
const answer: HelpAnswer = {
  agents: [
    {
      agent: "claude",
      state: "not-signed-in",
      version: "2.1.9 (Claude Code)",
      signInCommand: privateText,
    },
  ],
  bot: {
    id: privateText,
    subscription: { id: privateText, name: privateText, homeChanged: true, out: null },
    folderMissing: true,
  },
  turn: {
    id: privateText,
    status: "failed",
    failureKind: "other",
    computer: privateText,
    resetsAt: null,
  },
  lowOnSpace: true,
};

it("#5792: a report excludes names, paths, addresses, sign-ins, errors and bad versions", () => {
  const version = "2.1.9 " + privateText;
  const checks = engineHelpChecks(
    { ...answer, agents: [{ ...answer.agents[0]!, version }] },
    viewer,
    { name: privateText, missingFolder: privateText },
  );
  const tainted = checks.map((check) => ({
    ...check,
    line: privateText,
    reason: privateText,
    source: privateText,
    words: privateText,
    account: privateText,
    causes: privateText,
    instead: privateText,
  }));
  const report = helpReport({ version, macOSVersion: privateText }, tainted, true);
  expect(report.map((line) => line.text)).toEqual([
    "Clawtrate version unavailable",
    "macOS version unavailable",
    "Claude Code version unavailable",
    "The program wasn’t available.",
    "The subscription’s folder changed.",
    "The bot’s folder is missing.",
    "The engine’s computer is low on space.",
    "The run failed.",
  ]);
  expect(JSON.stringify(report)).not.toContain("Private");
});

it("#5792: a remote program never borrows a local version or a computer’s name", () => {
  const bot = {
    ...answer.bot!,
    elsewhere: true as const,
    computer: { name: privateText, connected: false },
  };
  const remote = engineHelpChecks({ ...answer, bot }, viewer);
  const lines = helpReport(info, remote, true).map((line) => line.text);
  expect(lines).toContain("Claude Code version unavailable");
  expect(lines).toContain("The work computer isn’t connected.");
  expect(lines.join(" ")).not.toContain("Private");
  expect(lines.join(" ")).not.toContain("2.1.9");
});

it("#5792: only affected programs appear in a general check and only known versions pass", () => {
  const checks = engineHelpChecks(
    {
      agents: [
        { agent: "codex", state: "ready", signInCommand: null, version: "1.2.3" },
        ...answer.agents,
      ],
    },
    viewer,
  );
  const report = helpReport(info, checks, false);
  expect(report.map((line) => line.text)).toEqual([
    "Clawtrate 0.2.255",
    "macOS 15.6 on this Mac",
    "Claude Code 2.1.9",
    "Claude Code wasn’t available.",
  ]);
  const fake = {
    ...checks.at(-1),
    finding: privateText,
    agent: privateText,
  } as unknown as HelpCheck;
  expect(helpReport(info, [fake], false)).toEqual([]);
  expect(helpReport(info, [engineCheck("answered")], false)).toEqual([]);
});

it("#5792: offline, silent and older engines can each be reported without a program", () => {
  const checks = [
    engineCheck("not-connected"),
    engineCheck("no-answer"),
    olderEngineCheck(privateText),
  ];
  expect(checks.map((check) => helpReport(info, [check], true).at(-1)?.text)).toEqual([
    "Clawtrate isn’t connected to the engine.",
    "The engine didn’t answer the checks.",
    "The engine is too old to run the checks.",
  ]);
});
