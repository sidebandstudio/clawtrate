import { HELP_CHECK_IDS, type HelpCheck, type HelpState } from "@clawtrate/core";
import { expect, it } from "vitest";
import {
  helpReport,
  offersReport,
  reportLink,
  REPORT_CONTACT,
  REPORT_WORDS,
} from "../src/help-report.ts";

const info = {
  engine: true,
  version: "0.2.4",
  system: { name: "macOS", version: "15.4" },
} as const;
const check: HelpCheck = {
  id: "attempt",
  outcome: "problem",
  failureKind: "model-refused",
  line: "",
  reason: "",
  source: "",
  words: null,
};
const help: HelpState = {
  status: "ready",
  origin: { gatewayId: null, target: 1 },
  checks: [
    { ...check, id: "program", outcome: "ok", agent: "claude", version: "2.1.9 (Claude Code)" },
    check,
  ],
  repair: null,
  checkedAt: 1,
  subject: null,
  attempts: [],
};

it("#5792: the editable report starts with a blank space, the failed check and its kind, and known versions", () => {
  expect(helpReport(help, info, "0.2.5")).toBe(`What happened


Run: The agent refused the model.

Clawtrate: 0.2.4
Engine: 0.2.5
System: macOS 15.4
Agent: Claude Code 2.1.9`);
  expect(helpReport(help, { ...info, version: "0.2.4-beta.20261219.2" }, "source")).toContain(
    "Clawtrate: 0.2.4-beta.20261219.2\nEngine: source",
  );
  expect(offersReport(help)).toBe(true);
  expect(offersReport({ ...help, checks: help.checks.slice(0, 1) })).toBe(false);
});

it("#5792: no check field, attempt or version can supply private words to a report", () => {
  const markers = [
    "Private Bot",
    "Private Person",
    "Private Laptop",
    "Private chat",
    ["", "Users", "private", "file"].join("/"),
    ["private", "example.com"].join("@"),
    ["192", "0", "2", "42"].join("."),
    "https://private.example.org",
    "wss://private.invalid",
    ["sk", "private", "key"].join("-"),
    "0.2.4-private",
    "0.2.4 (Private Person)",
    "constructor",
  ];
  for (const marker of markers) {
    const planted = {
      id: marker,
      outcome: marker,
      agent: marker,
      version: marker,
      failureKind: marker,
      unexplained: marker,
      line: marker,
      reason: marker,
      source: marker,
      words: marker,
      account: marker,
      fix: marker,
      instead: marker,
      causes: marker,
    } satisfies Record<keyof HelpCheck, string> as unknown as HelpCheck;
    const report = helpReport(
      {
        ...help,
        checks: [
          planted,
          { ...planted, outcome: "problem" },
          ...HELP_CHECK_IDS.map((id) => ({ ...planted, id, outcome: "problem" as const })),
          { ...planted, id: "program", agent: "codex", outcome: "problem" },
        ],
        origin: { gatewayId: marker, target: 1 },
        subject: { botId: marker, run: { key: marker, runId: marker } },
        attempts: [{ at: 1, code: marker, stage: "open", kind: marker as "unknown", close: null }],
      },
      { ...info, version: marker, system: { name: marker, version: marker } },
      marker,
    );
    expect(report).not.toContain(marker);
    expect(report).toContain("Agent: not known, Codex not known");
    expect(report).toContain("Clawtrate: not known\nEngine: not known\nSystem: not known");
    expect(helpReport(help, { ...info, system: { name: "iOS", version: marker } }, null)).toContain(
      "System: iOS not known",
    );
  }
});

it("#5792: a failed gateway connection names only the recorded kind of attempt", () => {
  const report = helpReport(
    {
      ...help,
      checks: [{ ...check, id: "connection" }],
      attempts: [{ at: 1, code: null, stage: "open", kind: "no-answer", close: null }],
    },
    { version: "0.2.4" },
    "2026.10.6",
  );
  expect(report).toContain("Connection: No answer in time.");
  expect(report).toContain("Gateway: 2026.10.6");
});

it("#5792: GitHub's bug form gets only the edited report, including edits to the version and agent", () => {
  const edit = "I pressed & tried #2.\nClawtrate: 0.2.8\nAgent: Codex 0.8.0";
  const link = reportLink(edit);
  expect(link.paste).toBe(false);
  const url = new URL(link.url);
  expect(url.origin + url.pathname).toBe("https://github.com/sidebandstudio/clawtrate/issues/new");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    template: "bug.yml",
    what: edit,
    version: "0.2.8",
    agent: "Codex 0.8.0",
  });
  expect(new URL(reportLink("Edited").url).searchParams.size).toBe(2);
});

it("#5792: a long report opens a blank form without putting even part of the text in the link", () => {
  const form = "https://github.com/sidebandstudio/clawtrate/issues/new?template=bug.yml";
  const room = 2000 - (form + "&what=").length;
  expect(reportLink("x".repeat(room)).paste).toBe(false);
  for (const text of ["x".repeat(room + 1), "é".repeat(400)]) {
    expect(reportLink(text)).toEqual({ url: form, paste: true });
  }
});

it("#5792: half an emoji and quotes stay in the report, and its link stays valid and short", () => {
  for (const half of ["\ud83d", "\udc00"]) {
    const { url, paste } = reportLink(`a${half}b \u{1F600}`);
    expect(paste).toBe(false);
    expect(new URL(url).searchParams.get("what")).toBe("a\ufffdb \u{1F600}");
  }
  const { url, paste } = reportLink("'".repeat(800));
  expect(paste).toBe(true);
  expect(new URL(url).href.length).toBeLessThanOrEqual(2000);
});

it("#8241: the private contact page has no report fields and explains who reads the report", () => {
  expect(REPORT_CONTACT).toBe("https://sideband.studio/contact");
  expect(REPORT_WORDS.contact).toBe("Write to us privately");
  expect(REPORT_WORDS.contactNotice).toBe(
    "Only the Clawtrate team reads this. Paste the report there.",
  );
  expect(REPORT_WORDS.notice).toContain("GitHub reports are public.");
});
