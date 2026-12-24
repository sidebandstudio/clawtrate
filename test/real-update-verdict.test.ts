// The real update check's decisions (e2e-packaged/real-update/verdict.ts) and its summary job
// (summary.ts). The check itself runs only on GitHub-hosted Macs.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  closedVerdict,
  lookForWindow,
  offerVerdict,
  remaining,
  summarize,
  summaryMarkdown,
  updateVerdict,
  WINDOW_MS,
  withinLimit,
  type SeenWindow,
} from "../e2e-packaged/real-update/verdict.ts";

const system = "ProductName:\tmacOS\nProductVersion:\t26.7.2\n";
const passed = {
  verdict: "passed",
  outcome: "updated in place",
  system,
  offeredVersion: "0.1.1-beta.20261123.7",
  installedVersion: "0.1.1-beta.20261123.7",
  downloaded: { install: { kind: "restart-available", offerId: "x" } },
} as const;
const inconclusive = {
  verdict: "inconclusive",
  outcome: "not this candidate: offered 0.1.1-beta.20261123.7, expected 0.1.1-beta.20261123.6",
  system,
  offeredVersion: "0.1.1-beta.20261123.7",
} as const;
const failed = {
  verdict: "failed",
  outcome: "not offered a restart: inspection-failed",
  system,
  offeredVersion: "0.1.1-beta.20261123.7",
  downloaded: { install: { kind: "unavailable-in-this-build", reason: "inspection-failed" } },
} as const;

it.each([
  ["the expected version", "1.2.0", "1.2.0", { verdict: "proceed" }],
  // #438: previous a dated beta, candidate 0.2.0; then previous 0.2.0, candidate 0.2.1.
  ["the first three-numbered beta, as expected", "0.2.0", "0.2.0", { verdict: "proceed" }],
  ["the next three-numbered beta, as expected", "0.2.1", "0.2.1", { verdict: "proceed" }],
  [
    "a three-numbered beta published while a run checks 0.2.0",
    "0.2.1",
    "0.2.0",
    { verdict: "inconclusive", reason: "offered 0.2.1, expected 0.2.0" },
  ],
  [
    "0.2.10 while 0.2.9 is expected (numeric, not text, order)",
    "0.2.10",
    "0.2.9",
    { verdict: "inconclusive", reason: "offered 0.2.10, expected 0.2.9" },
  ],
  [
    "the dated beta installed first, when 0.2.0 is expected",
    "0.1.1-beta.20261211.5",
    "0.2.0",
    { verdict: "failed", reason: "offered 0.1.1-beta.20261211.5, expected 0.2.0" },
  ],
  [
    "0.2.0 again, when 0.2.1 is expected",
    "0.2.0",
    "0.2.1",
    { verdict: "failed", reason: "offered 0.2.0, expected 0.2.1" },
  ],
  ["any version when none is expected", "1.2.0", undefined, { verdict: "proceed" }],
  [
    "a newer version than expected (published mid-run)",
    "1.3.0",
    "1.2.0",
    { verdict: "inconclusive", reason: "offered 1.3.0, expected 1.2.0" },
  ],
  [
    "a newer version than an explicit candidate the feed has moved past",
    "1.3.0",
    "1.1.0",
    { verdict: "inconclusive", reason: "offered 1.3.0, expected 1.1.0" },
  ],
  [
    "a later run of the same day (numeric, not text, order)",
    "0.1.1-beta.20261123.11",
    "0.1.1-beta.20261123.7",
    {
      verdict: "inconclusive",
      reason: "offered 0.1.1-beta.20261123.11, expected 0.1.1-beta.20261123.7",
    },
  ],
  [
    "the stable release after its betas",
    "0.1.1",
    "0.1.1-beta.20261123.7",
    { verdict: "inconclusive", reason: "offered 0.1.1, expected 0.1.1-beta.20261123.7" },
  ],
  [
    "an older version than expected (an explicit candidate the feed never reached)",
    "1.1.0",
    "1.2.0",
    { verdict: "failed", reason: "offered 1.1.0, expected 1.2.0" },
  ],
  [
    "the version already installed",
    "0.1.1-beta.20261123.6",
    "0.1.1-beta.20261123.7",
    { verdict: "failed", reason: "offered 0.1.1-beta.20261123.6, expected 0.1.1-beta.20261123.7" },
  ],
  ["an empty version", "", "1.2.0", { verdict: "failed", reason: "offered , expected 1.2.0" }],
  [
    "no version",
    undefined,
    "1.2.0",
    { verdict: "failed", reason: "offered undefined, expected 1.2.0" },
  ],
  [
    "no version when none is expected",
    undefined,
    undefined,
    { verdict: "failed", reason: "offered undefined, expected a version" },
  ],
  [
    "a malformed version",
    "1.3.0 ",
    "1.2.0",
    { verdict: "failed", reason: "offered 1.3.0 , expected 1.2.0" },
  ],
] as const)("an offer of %s", (_, offered, expected, verdict) => {
  expect(offerVerdict(offered, expected)).toEqual(verdict);
});

it("counts the time left to a deadline, never below zero", () => {
  expect(remaining(10_000, 4_000)).toBe(6_000);
  expect(remaining(10_000, 12_000)).toBe(0);
});

it("a call within its limit settles with its answer, and one past it is abandoned", async () => {
  expect(await withinLimit("a quick call", 1_000, Promise.resolve(42))).toBe(42);
  let abandoned = false;
  await expect(
    withinLimit("a call with no answer", 20, new Promise(() => {}), () => (abandoned = true)),
  ).rejects.toThrow("no answer within 20 ms to a call with no answer");
  expect(abandoned).toBe(true);
});

const APP = 41;
const seen = (pid: number, layer: number, size: [number, number], owner = "Clawtrate") =>
  ({ pid, owner, layer, bounds: { Width: size[0], Height: size[1] } }) satisfies SeenWindow;
const appWindow = seen(APP, 0, [1200, 800]);
const notTheWindow = [
  seen(APP, 25, [30, 24]),
  seen(APP, 8, [420, 320]),
  seen(APP, 0, [320, 80]),
  seen(12, 20, [1440, 70], "Dock"),
  seen(77, 0, [900, 600], "Finder"),
];

/** A look at lists that follow one another, the last again and again, on a clock of its own. */
async function look(lists: (SeenWindow[] | "unreadable")[], listing = 0) {
  let clock = 0;
  let asked = 0;
  const found = await lookForWindow(
    async () => {
      clock += listing;
      const list = lists[Math.min(asked++, lists.length - 1)]!;
      if (list === "unreadable") throw new Error("no list");
      return list;
    },
    APP,
    0,
    () => clock,
    async (ms) => void (clock += ms),
  );
  return { ...found, asked };
}

it("#5137: the window of the updated app's own process is found as soon as it is there", async () => {
  expect(await look([[appWindow]])).toEqual({
    shown: true,
    ms: 0,
    windows: [appWindow],
    asked: 1,
  });
  expect(await look(["unreadable", notTheWindow, [appWindow]])).toMatchObject({
    shown: true,
    ms: 1_000,
    asked: 3,
  });
});

it("#5137: a menu bar item, an alert, a small panel, the Dock or another app is no window", async () => {
  const found = await look([notTheWindow]);
  expect(found).toMatchObject({ shown: false, ms: WINDOW_MS, windows: notTheWindow });
});

it("#5137: a slow Mac's window counts when the last list, after the 30 s, has it", async () => {
  // Each list takes 20 s: the second is asked for within the time and answered after it.
  expect(await look([[], [], [appWindow]], 20_000)).toMatchObject({ shown: true, asked: 3 });
  expect(await look([[], [], []], 20_000)).toMatchObject({ shown: false, asked: 3 });
});

it("#5137: a list that can't be read after the 30 s is asked for twice again", async () => {
  const early = Array.from({ length: WINDOW_MS / 500 }, () => [] as SeenWindow[]);
  expect(await look([...early, "unreadable", "unreadable", [appWindow]])).toMatchObject({
    shown: true,
  });
  expect(await look([...early, "unreadable"])).toMatchObject({
    shown: false,
    windows: null,
    asked: early.length + 3,
  });
});

const shown = { shown: true, ms: 900, windows: [appWindow] };
const missing = { shown: false, ms: WINDOW_MS, windows: notTheWindow };
const unlisted = { shown: false, ms: WINDOW_MS, windows: null };
const updated = { inPlace: true, pid: APP, before: shown, after: shown, sameData: true };

it("#5137: an update passes only with its window back, and a failure says what was on screen", () => {
  expect(updateVerdict(updated)).toEqual({ verdict: "passed", outcome: "updated in place" });
  expect(updateVerdict({ ...updated, after: missing })).toEqual({
    verdict: "failed",
    outcome:
      "updated in place, but process 41 showed no window within 30 s; on screen: Clawtrate (process 41, layer 25, 30x24), Clawtrate (process 41, layer 8, 420x320), Clawtrate (process 41, layer 0, 320x80), Finder (process 77, layer 0, 900x600)",
  });
  expect(updateVerdict({ ...updated, after: { ...missing, windows: [] } }).outcome).toMatch(
    /on screen: none$/,
  );
  // In whichever data folder: a window that was open has to be back.
  expect(updateVerdict({ ...updated, after: missing, sameData: false }).verdict).toBe("failed");
});

it("#5137: an update that isn't in place fails, whatever the windows say", () => {
  const failure = { verdict: "failed", outcome: "not updated in place" };
  expect(updateVerdict({ ...updated, inPlace: false })).toEqual(failure);
  expect(updateVerdict({ ...updated, inPlace: false, before: unlisted })).toEqual(failure);
  expect(updateVerdict({ ...updated, pid: null, after: null })).toEqual(failure);
});

it.each([
  [
    "the windows couldn't be listed after it",
    { after: unlisted },
    "the windows on screen couldn't be listed",
  ],
  [
    "the windows couldn't be listed before it",
    { before: unlisted },
    "the windows on screen couldn't be listed",
  ],
  [
    "no window was open before it",
    { before: missing, after: missing },
    "the previous version had no window open before it",
  ],
  [
    "the new version is in another data folder",
    { sameData: false },
    "into another data folder than the previous version's",
  ],
])("#5137: an update is neither passed nor failed when %s", (_, change, why) => {
  expect(updateVerdict({ ...updated, ...change })).toEqual({
    verdict: "inconclusive",
    outcome: `updated in place, but ${why}`,
  });
});

it("a failure anywhere fails the run; an inconclusive image makes it inconclusive, not failed", () => {
  const all = (each: object | null) => ({
    "macos-15": passed,
    "macos-26": passed,
    "xcode-27": each,
  });
  expect(summarize("a", "b", all(passed))).toMatchObject({ verdict: "passed", passed: true });
  expect(summarize("a", "b", all(inconclusive))).toMatchObject({
    verdict: "inconclusive",
    passed: false,
  });
  expect(summarize("a", "b", all(failed))).toMatchObject({ verdict: "failed", passed: false });
  expect(
    summarize("a", "b", { "macos-15": inconclusive, "macos-26": failed, "xcode-27": passed })
      .verdict,
  ).toBe("failed");
  // An image with no result, or one from before verdicts, failed.
  expect(summarize("a", "b", all(null)).images["xcode-27"]).toMatchObject({
    verdict: "failed",
    outcome: "no result",
  });
  expect(summarize("a", "b", all({ outcome: "updated in place" })).verdict).toBe("failed");
  expect(summarize("a", "b", {}).verdict).toBe("failed");
});

it("summarizes each image apart, with its macOS version, offer and install", () => {
  const summary = summarize("0.1.1-beta.20261123.6", "0.1.1-beta.20261123.6", {
    "macos-15": failed,
    "xcode-27": inconclusive,
  });
  expect(summary).toEqual({
    previous: "0.1.1-beta.20261123.6",
    candidate: "0.1.1-beta.20261123.6",
    verdict: "failed",
    passed: false,
    images: {
      "macos-15": {
        verdict: "failed",
        passed: false,
        warning: false,
        outcome: "not offered a restart: inspection-failed",
        system: "26.7.2",
        offered: "0.1.1-beta.20261123.7",
        installed: null,
        install: { kind: "unavailable-in-this-build", reason: "inspection-failed" },
      },
      "xcode-27": {
        verdict: "inconclusive",
        passed: false,
        warning: false,
        outcome:
          "not this candidate: offered 0.1.1-beta.20261123.7, expected 0.1.1-beta.20261123.6",
        system: "26.7.2",
        offered: "0.1.1-beta.20261123.7",
        installed: null,
        install: {},
      },
    },
  });
  expect(summaryMarkdown(summary)).toBe(
    [
      "Real update 0.1.1-beta.20261123.6 to 0.1.1-beta.20261123.6: FAILED",
      "",
      "- macos-15, window open (26.7.2): failed, not offered a restart: inspection-failed",
      "- xcode-27, window open (26.7.2): inconclusive, not this candidate: offered 0.1.1-beta.20261123.7, expected 0.1.1-beta.20261123.6",
      "",
    ].join("\n"),
  );
});

const away = { dock: true };
const stayedClosed = {
  inPlace: true,
  pid: APP,
  before: away,
  after: { look: missing, dock: true },
  sameData: true,
};

it("#5137: an update with the window closed passes only without one, its Dock icon as it was", () => {
  expect(closedVerdict(stayedClosed)).toEqual({
    verdict: "passed",
    outcome: "updated in place with its window closed, and it stayed closed",
  });
  expect(
    closedVerdict({
      ...stayedClosed,
      before: { dock: false },
      after: { look: missing, dock: false },
    }).verdict,
  ).toBe("passed");
  expect(closedVerdict({ ...stayedClosed, after: { look: shown, dock: true } })).toEqual({
    verdict: "failed",
    warning: true,
    outcome:
      "updated in place with its window closed, but process 41 opened one after 900 ms; on screen: Clawtrate (process 41, layer 0, 1200x800)",
  });
  expect(closedVerdict({ ...stayedClosed, after: { look: missing, dock: false } })).toEqual({
    verdict: "failed",
    warning: true,
    outcome:
      "updated in place with its window closed, but process 41 has no Dock icon, and the previous version had one",
  });
  expect(closedVerdict({ ...stayedClosed, before: { dock: false } }).verdict).toBe("failed");
  // An app that isn't running has no window either.
  // And that is a failed update, not a warning.
  const failure = { verdict: "failed", outcome: "not updated in place" };
  expect(closedVerdict({ ...stayedClosed, inPlace: false })).toEqual(failure);
  expect(closedVerdict({ ...stayedClosed, pid: null, after: null })).toEqual(failure);
});

it.each([
  [
    "the window couldn't be closed",
    { before: null },
    "the previous version's window couldn't be closed before it",
  ],
  [
    "the windows couldn't be listed",
    { after: { look: unlisted, dock: true } },
    "the windows on screen couldn't be listed",
  ],
  [
    "the Dock icon couldn't be read",
    { after: { look: missing, dock: null } },
    "its Dock icon couldn't be read",
  ],
  [
    "the new version is in another data folder",
    { after: { look: shown, dock: true }, sameData: false },
    "into another data folder than the previous version's",
  ],
])("#5137: a closed window says nothing when %s", (_, change, why) => {
  expect(closedVerdict({ ...stayedClosed, ...change })).toEqual({
    verdict: "inconclusive",
    outcome: `updated in place, but ${why}`,
  });
});

it("#5137: the summary says which failed, the window open or the window closed", () => {
  const lines = (open: object | null, closed: object | null) =>
    summaryMarkdown(
      summarize("1.0.0", "1.1.0", { "macos-15": open, "macos-15-window-closed": closed }),
    ).split("\n");
  expect(lines(passed, null)).toEqual([
    "Real update 1.0.0 to 1.1.0: FAILED",
    "",
    "- macos-15, window open (26.7.2): passed, updated in place",
    "- macos-15, window closed before the restart (unknown macOS): failed, no result",
    "",
  ]);
  expect(lines(failed, passed)).toContain(
    "- macos-15, window open (26.7.2): failed, not offered a restart: inspection-failed",
  );
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs the summary job over `results`, an image with null having left none. */
function summaryJob(results: Record<string, object | null>) {
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-real-update-summary-"));
  dirs.push(dir);
  mkdirSync(join(dir, "results"));
  for (const [image, each] of Object.entries(results)) {
    if (each === null) continue;
    mkdirSync(join(dir, "results", `real-update-${image}`));
    writeFileSync(
      join(dir, "results", `real-update-${image}`, "result.json"),
      JSON.stringify(each),
    );
  }
  const ran = spawnSync(
    process.execPath,
    [
      resolve(import.meta.dirname, "../e2e-packaged/real-update/summary.ts"),
      "results",
      ...Object.keys(results),
    ],
    {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        PREVIOUS: "1.0.0",
        CANDIDATE: "1.1.0",
        GITHUB_STEP_SUMMARY: join(dir, "step-summary.md"),
      },
    },
  );
  return {
    status: ran.status,
    stdout: ran.stdout,
    stderr: ran.stderr,
    summary: JSON.parse(readFileSync(join(dir, "real-update-summary.json"), "utf8")),
    page: readFileSync(join(dir, "step-summary.md"), "utf8"),
  };
}

it.each([
  ["passed", 0, passed],
  ["inconclusive", 0, inconclusive],
  ["failed", 1, failed],
] as const)("the summary job exits %s with %i", (verdict, status, result) => {
  const ran = summaryJob({ "macos-15": passed, "macos-26": result });
  expect(ran.status, ran.stderr).toBe(status);
  expect(ran.summary).toMatchObject({ previous: "1.0.0", candidate: "1.1.0", verdict });
  // A green run that isn't a pass says so on the run's page, and why.
  expect(
    ran.stdout.includes(
      `::warning title=Real update inconclusive::macos-26: ${inconclusive.outcome}.`,
    ),
  ).toBe(verdict === "inconclusive");
  expect(ran.page).toContain(
    `Real update 1.0.0 to 1.1.0: ${verdict === "failed" ? "FAILED" : verdict}`,
  );
});

const reopened = { ...passed, verdict: "failed", warning: true, outcome: "a window opened" };
const CLOSED_WARNING =
  "::warning title=Closed window not kept::macos-15-window-closed: a window opened";

it("#5137: a closed window that alone wasn't kept leaves the run green, with a warning", () => {
  const ran = summaryJob({ "macos-15": passed, "macos-15-window-closed": reopened });
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.summary).toMatchObject({
    verdict: "passed",
    images: { "macos-15-window-closed": { verdict: "failed", passed: false, warning: true } },
  });
  expect(ran.stdout).toContain(CLOSED_WARNING);
  expect(ran.page).toContain(
    "- macos-15, window closed before the restart (26.7.2): failed (a warning), a window opened",
  );
});

it("#5137: an open window that didn't come back fails the run, whatever the closed one did", () => {
  const gone = { ...passed, verdict: "failed", outcome: "no window" };
  for (const closed of [passed, reopened]) {
    const ran = summaryJob({ "macos-15": gone, "macos-15-window-closed": closed });
    expect(ran.status, ran.stderr).toBe(1);
    expect(ran.summary.verdict).toBe("failed");
    expect(ran.stdout.includes(CLOSED_WARNING)).toBe(closed === reopened);
  }
});

it("#5137: no result, or a failed update, with the window closed fails the run as elsewhere", () => {
  for (const closed of [null, failed]) {
    const ran = summaryJob({ "macos-15": passed, "macos-15-window-closed": closed });
    expect(ran.status, ran.stderr).toBe(1);
    expect(ran.summary).toMatchObject({
      verdict: "failed",
      images: { "macos-15-window-closed": { verdict: "failed", warning: false } },
    });
  }
});
