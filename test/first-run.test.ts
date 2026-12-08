import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertPublic,
  FIRST_MESSAGE,
  headingId,
  publicResult,
  withholdResult,
  type RawResult,
} from "../e2e-packaged/first-run/public-result.ts";
import {
  composerLabel,
  conversationView,
  gatewayRows,
  gatewayVersionOf,
  grantedScopes,
  pictureDecision,
  privateText,
  repliesIn,
  replyAfterSend,
  REQUIRED_SCOPES,
  screenOf,
} from "../e2e-packaged/first-run/screens.ts";
import { tempDir } from "./temp-dir.ts";
import { EventEmitter } from "node:events";
import {
  ACCOUNT_SAVE_LEAST_TRY_MS,
  ACCOUNT_SAVE_PATIENCE_MS,
  RESULT_RESERVE_MS,
  SaveCancelled,
  saveWithPatience,
  WALK_BUDGET_MS,
  writeOnce,
  WriterWouldNotEnd,
  type Writer,
} from "../e2e-packaged/first-run/patience.ts";
import {
  createSampler,
  OBSERVATION_FAILURES,
  OBSERVATION_PAUSES_MS,
  ObservationError,
} from "../e2e-packaged/first-run/sampler.ts";
import { FIRST_BOT_RECONNECT_WAIT_MS } from "../packages/ui/src/bots/words.ts";
import { releaseDigest } from "../e2e-packaged/first-run/release-digest.ts";
import { planReply } from "../tools/dev-gateway/src/scripts.ts";
import {
  appNotes,
  computerMessage,
  conversationFacts,
  headingWords,
  modelSawOf,
  overlaps,
  placeFor,
  pointsIn,
  within,
  rowWordOf,
  windowFacts,
} from "../e2e-packaged/first-run/this-mac.ts";
import {
  settingsReadCounts,
  settingsReadLog,
} from "../e2e-packaged/first-run/settings-read-log.ts";
import {
  ENGINE_STEPS,
  forbiddenKind,
  forbiddenScreen,
  STEPS,
  verdict,
} from "../e2e-packaged/first-run/verdict.ts";

describe("Public settings-read log", () => {
  it("keeps the shipped retry, answer and give-up records", () => {
    const lines = [
      "[setup] settings read: attempt 1 of 3 gave no answer (deadline) in 2001 ms; reading again",
      "[setup] settings read: attempt 2 answered in 63 ms",
      "[setup] settings read: attempt 3 of 3 gave no answer (unusable answer) in 888 ms; giving up",
      "[setup] settings read: attempt 1 of 3 gave no answer (deadline) in 4001 ms; giving up",
    ];
    expect(settingsReadLog(lines.join("\r\n"))).toEqual(lines);
  });

  it("rejects unexpected reasons, numbers and extra text on either side", () => {
    const event = "[setup] settings read: attempt 2 answered in 63 ms";
    expect(
      settingsReadLog(
        [
          "gateway token: fixture-token",
          `${event} account=fixture-account`,
          `fixture-account ${event}`,
          event.replace("63", "1234567890"),
          "[setup] settings read: attempt 1 of 3 gave no answer (fixture-token) in 2001 ms; reading again",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("counts re-reads, answers and give-ups", () => {
    expect(
      settingsReadCounts([
        "[setup] settings read: attempt 1 of 3 gave no answer (deadline) in 2079 ms; reading again",
        "[setup] settings read: attempt 2 answered in 518 ms",
      ]),
    ).toEqual({ readingAgain: 1, answered: 1, givingUp: 0 });
  });
});

const passed = () =>
  STEPS.map((step) => ({
    step,
    status: "passed" as const,
    seconds: 1,
    text: "Visible text",
    screenshot: "step.png",
  }));

describe("Packaged first run verdict", () => {
  it("passes after all six steps pass in order", () => expect(verdict(passed())).toBe("passed"));

  it("fails when a step fails or is not reached", () => {
    for (const status of ["failed", "not-reached"] as const) {
      const results = passed();
      expect(verdict(results.map((step, i) => (i === 2 ? { ...step, status } : step)))).toBe(
        "failed",
      );
    }
  });

  it("fails if a step is omitted, duplicated or out of order", () => {
    const results = passed();
    expect(verdict(results.slice(0, -1))).toBe("failed");
    expect(verdict([...results, results[0]!])).toBe("failed");
    expect(verdict([...results].reverse())).toBe("failed");
  });
});

describe("Packaged first run forbidden screens", () => {
  it.each([
    ["AXHeading", "Approve this device"],
    [
      "AXSystemDialog",
      "The git command requires the command line developer tools. Would you like to install the tools now?",
    ],
    ["AXSystemDialog", "Allow “node” to find devices on local networks?"],
    ["SystemPermissionWindow", "macOS permission window owned by UserNotificationCenter"],
    ["AXStaticText", "A pairing request is waiting for the gateway owner."],
    ["AXHeading", "Approval required"],
    ["AXButton", "Allow once"],
    ["AXButton", "Give this device full control"],
    ["AXTextField", "Gateway address"],
    ["AXSecureTextField", "Gateway token, for pairing"],
    ["AXStaticText", "Open a terminal and run the command."],
    ["AXStaticText", "Run this command in your terminal."],
  ])("stops on %s %s", (role, text) => {
    expect(forbiddenScreen([{ role, text }])).toBe(text);
  });

  it("allows the setup confirmation, a non-editable address, and a message composer", () => {
    expect(
      forbiddenScreen([
        { role: "AXStaticText", text: "Set up OpenClaw on this computer?" },
        { role: "AXButton", text: "Set up OpenClaw" },
        { role: "AXStaticText", text: "Gateway address" },
        { role: "AXTextArea", text: "Message your bot" },
      ]),
    ).toBeNull();
  });
});

describe("Packaged first run forbidden kinds", () => {
  it("names each forbidden screen by a fixed kind", () => {
    expect(forbiddenKind({ role: "AXButton", text: "Allow once" })).toBe("approval-button");
    expect(
      forbiddenKind({
        role: "AXSystemDialog",
        text: "Allow “node” to find devices on local networks?",
      }),
    ).toBe("local-network-prompt");
    expect(forbiddenKind({ role: "AXSecureTextField", text: "Gateway token" })).toBe(
      "address-or-token-field",
    );
    expect(forbiddenKind({ role: "AXStaticText", text: "Gateway address" })).toBeNull();
  });
});

// Strings a failure could carry that must never reach the public result.
const TOKEN = "3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c3e5b7d";
const PRIVATE_PATH = join(homedir(), ".openclaw-clawtrate", "openclaw.json");
const EMAIL = "someone@example.com";
const SEEDED = [TOKEN, PRIVATE_PATH, EMAIL];
const seeded = (label: string) => `${label} ${TOKEN} ${PRIVATE_PATH} ${EMAIL}`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function rawResult(): RawResult {
  return {
    mode: "pull-request",
    testedCommit: COMMIT,
    pullRequestHead: COMMIT,
    releaseVersion: null,
    steps: STEPS.map((step, index) => ({
      step,
      status: index < 5 ? "passed" : index === 5 ? "failed" : "not-reached",
      seconds: 1.5,
      outcome: index === 5 ? "screen-did-not-appear" : "clean",
      waitingFor: index === 5 ? "scripted-reply" : null,
      lastHeading: index === 5 ? seeded("Bot") : null,
      message: seeded("Could not read the Clawtrate window."),
      screenshot: `0${index + 1}-${step}.png`,
    })),
    pictures: STEPS.map((step, index) => ({
      file: `0${index + 1}-${step}.png`,
      screen: index === 0 ? null : "connect-an-account",
      withheld: index === 0 ? "not-a-window-crop" : index === 5 ? "unrecognised-screen" : null,
    })),
    journey: {
      installFinishedAt: 100,
      workspaceAt: 130,
      replyAt: 190,
      changedSinceLookAt: null,
      cards: [
        { step: "connect-with-full-control", seconds: 131, headings: ["Connect an account"] },
        { step: "first-bot-replies", seconds: 150, headings: [seeded("Uses"), "No tasks yet"] },
      ],
    },
    gatewayVersion: { reported: "2026.11.10", expected: "2026.11.10" },
    scopes: { inspected: true, seen: [...REQUIRED_SCOPES, TOKEN, EMAIL] },
    appOutput: [
      "[setup] settings read: attempt 1 of 3 gave no answer (deadline) in 2079 ms; reading again",
      `[setup] settings read: attempt 2 answered in 518 ms ${EMAIL}`,
      "[setup] settings read: attempt 2 answered in 518 ms",
      `gateway token: ${TOKEN}`,
      `config: ${PRIVATE_PATH}`,
    ].join("\n"),
    accountSheet: {
      outcome: "advanced-without-press",
      observedReconnect: true,
      secondsSinceAccountSaved: 12,
      secondsAvailable: 3,
    },
    accountProbe: { checkingScreenObserved: true, scriptedResponses: 1 },
    accountTiming: {
      configAt: 120,
      savedAt: 121,
      railReconnectingAt: 122,
      railConnectedAt: 125,
      savedBeforeConnected: true,
    },
    pressCounts: { person: 4, inspection: 2, fixture: 0 },
    accessibility: { rereads: 1, recovered: 1, lostRead: "conversation-read" },
    trace: [
      {
        kind: "press",
        text: "Set up OpenClaw here",
        purpose: "person",
        performed: true,
        seconds: 9,
        step: "install-openclaw",
      },
      {
        kind: "press",
        text: seeded("Create bot"),
        purpose: "person",
        performed: true,
        seconds: 160,
        step: "first-bot-replies",
      },
      { kind: "type", text: FIRST_MESSAGE, seconds: 170, step: "first-bot-replies" },
      { kind: "type", text: seeded("typed"), seconds: 171, step: "first-bot-replies" },
      {
        kind: "fixture",
        text: seeded("Started the provider"),
        seconds: 120,
        step: "configure-scripted-provider",
      },
      {
        kind: "screen",
        text: seeded("Make your first bot"),
        seconds: 150,
        step: "first-bot-replies",
      },
    ],
    diagnostics: {
      activeDeveloperDirectory: false,
      gitIsAppleStub: true,
      otherGits: 0,
      stubCalled: "not-called",
      dialogShown: "not-observed",
      installerProcessObserved: false,
      permissionWindowOwners: ["UserNotificationCenter", seeded("owner")],
      notFoundAdvancedCount: 1,
      afterConnectionSeconds: 60,
      homeMode: "750",
      homeOwnedByAppUser: true,
      homeIsDirectory: true,
      localGatewayHelper: "added-by-check",
    },
  };
}

describe("Packaged first run public result", () => {
  it("keeps only fixed ids from a failure seeded with a token, a home path and an e-mail", () => {
    const result = assertPublic(publicResult(rawResult()));
    const text = JSON.stringify(result);
    for (const value of SEEDED) expect(text).not.toContain(value);
    expect(text).not.toContain(homedir());
    expect(result.verdict).toBe("failed");
    expect(result.failure).toBe("step-failed");
    expect(result.steps[5]).toMatchObject({
      outcome: "screen-did-not-appear",
      waitingFor: "scripted-reply",
      lastScreen: "unlisted",
    });
    expect(result.screensBetweenConnectAndReply).toEqual([
      { step: "connect-with-full-control", seconds: 131, screens: ["connect-an-account"] },
      { step: "first-bot-replies", seconds: 150, screens: ["unlisted", "no-tasks-yet"] },
    ]);
    expect(result.trace.map((entry) => ("id" in entry ? entry.id : null))).toEqual([
      "set-up-openclaw-here",
      "unlisted",
      "first-message",
      "unlisted",
      "unlisted",
    ]);
    expect(result.settingsReads).toEqual({
      lines: [
        "[setup] settings read: attempt 1 of 3 gave no answer (deadline) in 2079 ms; reading again",
        "[setup] settings read: attempt 2 answered in 518 ms",
      ],
      readingAgain: 1,
      answered: 1,
      givingUp: 0,
      recoveredAfterReadingAgain: true,
    });
    expect(result.scopes).toEqual({ status: "verified", granted: [...REQUIRED_SCOPES] });
    expect(result.diagnostics.permissionWindowOwners).toEqual(["UserNotificationCenter", "other"]);
    expect(result.timings).toMatchObject({ installEndToWorkspace: 30, workspaceToReply: 60 });
    expect(result.accountTiming).toMatchObject({
      railConnectedAt: 125,
      savedBeforeConnected: true,
    });
  });

  it("names a step's picture only when it was published, and says why others were withheld", () => {
    const result = publicResult(rawResult());
    expect(result.steps.map(({ screenshot }) => screenshot)).toEqual([
      null,
      "02-openclaw-not-found.png",
      "03-install-openclaw.png",
      "04-connect-with-full-control.png",
      "05-configure-scripted-provider.png",
      null,
    ]);
    expect(result.pictures[0]).toEqual({
      file: "01-clean-mac.png",
      screen: null,
      withheld: "not-a-window-crop",
    });
    expect(result.pictures[5]!.withheld).toBe("unrecognised-screen");
    const raw = rawResult();
    raw.pictures = [{ file: seeded("x"), screen: seeded("y"), withheld: null }];
    raw.pictures.push({ file: "06-first-bot-replies.png", screen: seeded("y"), withheld: TOKEN });
    expect(assertPublic(publicResult(raw)).pictures).toEqual([
      { file: "06-first-bot-replies.png", screen: "unlisted", withheld: "unlisted" },
    ]);
  });

  it("names the read that lost the view of the app by a fixed id only", () => {
    const raw = rawResult();
    expect(assertPublic(publicResult(raw)).accessibility).toEqual({
      rereads: 1,
      recovered: 1,
      lostRead: "conversation-read",
    });
    raw.accessibility.lostRead = "window-read";
    expect(publicResult(raw).accessibility.lostRead).toBe("window-read");
    for (const value of [TOKEN, seeded("read"), null]) {
      raw.accessibility.lostRead = value;
      expect(assertPublic(publicResult(raw)).accessibility.lostRead).toBeNull();
    }
  });

  it("on the engine, passes on its two steps alone, with no gateway to check", () => {
    const raw = rawResult();
    raw.onEngine = true;
    raw.scopes = { inspected: false, seen: [] };
    raw.gatewayVersion = { reported: null, expected: "2026.11.10" };
    raw.steps = ENGINE_STEPS.map((step, index) => ({
      step,
      status: "passed",
      seconds: 1,
      outcome: index === 0 ? "clean" : "opened-on-engine",
      screenshot: null,
    }));
    const result = assertPublic(publicResult(raw));
    expect(result).toMatchObject({ verdict: "passed", failure: null, onEngine: true });
    expect(result.steps.map(({ step }) => step)).toEqual(["clean-mac", "opens-on-engine"]);
    // Its step that found a connect screen, or no engine running, fails the walk.
    for (const outcome of ["connect-screen-on-engine", "engine-not-running"]) {
      raw.steps[1] = {
        ...raw.steps[1]!,
        status: "failed",
        outcome,
        waitingFor: "engine-workspace",
      };
      expect(assertPublic(publicResult(raw))).toMatchObject({
        verdict: "failed",
        failure: "step-failed",
        steps: [
          { status: "passed" },
          { status: "failed", outcome, waitingFor: "engine-workspace" },
        ],
      });
    }
    // A gateway's walk is still judged as one.
    expect(verdict(raw.steps)).toBe("failed");
  });

  it("passes a full walk and records the version against the build's pin", () => {
    const raw = rawResult();
    raw.steps = raw.steps.map((step) => ({ ...step, status: "passed", outcome: "replied" }));
    expect(publicResult(raw)).toMatchObject({
      verdict: "passed",
      failure: null,
      tested: { mode: "pull-request", commit: COMMIT },
      gatewayVersion: { reported: "2026.11.10", expected: "2026.11.10", matches: true },
    });
    raw.mode = "push";
    expect(publicResult(raw).tested.mode).toBe("push");
    raw.gatewayVersion.reported = "2026.11.11";
    expect(publicResult(raw).verdict).toBe("failed");
    raw.gatewayVersion = { reported: seeded("OpenClaw"), expected: null };
    expect(publicResult(raw)).toMatchObject({
      verdict: "failed",
      gatewayVersion: { reported: null, matches: null },
    });
  });

  it("requires the six grants the check names, not the app's own list", () => {
    expect(REQUIRED_SCOPES).toEqual([
      "operator.read",
      "operator.write",
      "operator.approvals",
      "operator.questions",
      "operator.admin",
      "operator.pairing",
    ]);
    const raw = rawResult();
    raw.steps = raw.steps.map((step) => ({ ...step, status: "passed", outcome: "replied" }));
    raw.scopes.seen = REQUIRED_SCOPES.filter((scope) => scope !== "operator.pairing");
    expect(publicResult(raw)).toMatchObject({ verdict: "failed", scopes: { status: "missing" } });
  });

  it("reports scopes it did not inspect, and a lost view of the app apart from a stopped app", () => {
    const raw = rawResult();
    raw.scopes = { inspected: false, seen: [] };
    raw.steps[5]!.outcome = "lost-view-of-app";
    expect(publicResult(raw)).toMatchObject({
      scopes: { status: "not-checked", granted: [] },
      failure: "lost-view-of-app",
    });
    raw.steps[5]!.outcome = "app-stopped";
    expect(publicResult(raw).failure).toBe("app-stopped");
    raw.steps[5]!.outcome = seeded("unknown");
    expect(publicResult(raw).steps[5]!.outcome).toBe("unexpected-error");
  });

  it.each(SEEDED)("rejects a result that carries %s in any field", (value) => {
    const result = publicResult(rawResult());
    expect(() => assertPublic({ ...result, failure: value })).toThrow(/unlisted value/);
    expect(() =>
      assertPublic({ ...result, steps: [{ ...result.steps[0]!, screenshot: value }] }),
    ).toThrow(/unlisted value/);
    expect(() =>
      assertPublic({ ...result, pictures: [{ file: value, screen: null, withheld: null }] }),
    ).toThrow(/unlisted value/);
    expect(() =>
      assertPublic({ ...result, settingsReads: { ...result.settingsReads, lines: [value] } }),
    ).toThrow(/unlisted value/);
    expect(() => assertPublic({ ...result, extra: { note: value } })).toThrow(/unlisted value/);
  });

  it("rejects a commit-shaped token outside the commit fields", () => {
    const result = publicResult(rawResult());
    expect(() => assertPublic({ ...result, failure: COMMIT })).toThrow(/unlisted value/);
  });

  it("names known headings and nothing else", () => {
    expect(headingId("Make your first bot")).toBe("make-your-first-bot");
    expect(headingId("Checking this account…")).toBe("checking-account");
    expect(headingId("OpenClaw settings found for work")).toBe("unlisted");
    for (const value of SEEDED) expect(headingId(value)).toBe("unlisted");
  });

  it("publishes no picture once the result is withheld", () => {
    const out = tempDir("first-run-out-");
    const raw = tempDir("first-run-raw-");
    writeFileSync(join(out, "02-openclaw-not-found.png"), "png");
    writeFileSync(join(out, "result.json"), JSON.stringify({ leaked: TOKEN }));
    withholdResult(out, raw);
    expect(readdirSync(out).sort()).toEqual(["result.json", "settings-read.log"]);
    expect(JSON.parse(readFileSync(join(out, "result.json"), "utf8"))).toEqual({
      verdict: "failed",
      failure: "step-failed",
      withheld: true,
    });
    expect(existsSync(join(raw, "02-openclaw-not-found.png"))).toBe(true);
  });
});

const picker = [
  { role: "AXStaticText", text: "Connect an account" },
  { role: "AXButton", text: "Close" },
  { role: "AXStaticText", text: "127.0.0.1:49271" },
];

describe("Packaged first run pictures", () => {
  it("recognises the screens the walk captures, a sheet before what is under it", () => {
    expect(screenOf(picker)).toBe("connect-an-account");
    expect(
      screenOf([
        { role: "AXTextArea", text: "Message Juniper" },
        { role: "AXStaticText", text: "Make your first bot" },
        { role: "AXButton", text: "Create bot" },
      ]),
    ).toBe("make-your-first-bot");
    expect(
      screenOf([
        { role: "AXTextArea", text: "Message Juniper" },
        { role: "AXStaticText", text: "Granted scopes" },
      ]),
    ).toBe("gateway-settings");
    expect(screenOf([{ role: "AXTextArea", text: "Message Juniper" }])).toBe("conversation");
    expect(screenOf([{ role: "AXStaticText", text: "Something else" }])).toBeNull();
  });

  it("publishes a window crop of a recognised screen, the same before and after", () => {
    expect(pictureDecision(picker, picker, true)).toEqual({
      screen: "connect-an-account",
      withheld: null,
    });
  });

  it("keeps a whole-display capture on the runner", () => {
    expect(pictureDecision(picker, picker, false).withheld).toBe("not-a-window-crop");
    // Only when the app is in front, its window whole and uncovered (review B4).
    expect(pictureDecision(picker, picker, true, false).withheld).toBe("not-in-front");
    // The Work pane as a drawer over the conversation is a screen the walk knows.
    const drawer = [
      { role: "AXButton", text: "Close work panel" },
      { role: "AXRadioButton", text: "Computer" },
    ];
    expect(pictureDecision(drawer, drawer, true)).toEqual({
      screen: "work-drawer",
      withheld: null,
    });
  });

  it("keeps a capture on the runner when a read around it failed", () => {
    expect(pictureDecision(null, picker, true).withheld).toBe("read-failed");
    expect(pictureDecision(picker, null, true).withheld).toBe("read-failed");
  });

  it("keeps a forbidden screen on the runner", () => {
    const token = [...picker, { role: "AXSecureTextField", text: "Gateway token" }];
    expect(pictureDecision(picker, token, true).withheld).toBe("forbidden-screen");
    const prompt = [{ role: "SystemPermissionWindow", text: "macOS permission window" }];
    expect(pictureDecision([...picker, ...prompt], picker, true).withheld).toBe("forbidden-screen");
  });

  it("keeps a screen with private-looking text on the runner", () => {
    const address = [192, 0, 2, 7].join(".");
    for (const text of [TOKEN, PRIVATE_PATH, EMAIL, `ws://${address}:18789`]) {
      expect(privateText(text)).toBe(true);
      const shown = [...picker, { role: "AXStaticText", text }];
      expect(pictureDecision(shown, picker, true).withheld).toBe("private-text");
    }
    for (const text of [
      "ws://127.0.0.1:49271",
      "Clawtrate Desktop · 5967ae2d",
      "Uses Acme acme:work.",
    ])
      expect(privateText(text)).toBe(false);
  });

  it("keeps an unrecognised or changing screen on the runner", () => {
    const other = [{ role: "AXStaticText", text: "Something else" }];
    expect(pictureDecision(other, other, true).withheld).toBe("unrecognised-screen");
    const conversation = [{ role: "AXTextArea", text: "Message Juniper" }];
    expect(pictureDecision(picker, conversation, true).withheld).toBe("screen-changed");
  });
});

describe("Packaged first run Gateway page", () => {
  const page = (version: string[]) => [
    { role: "AXButton", text: "Gateway" },
    { role: "AXHeading", text: "Gateway" },
    { role: "AXStaticText", text: "Gateway" },
    { role: "AXStaticText", text: "Address" },
    { role: "AXStaticText", text: "ws://127.0.0.1:49271" },
    { role: "AXStaticText", text: "Granted scopes" },
    { role: "AXStaticText", text: REQUIRED_SCOPES.join(", ") },
    { role: "AXStaticText", text: "Access" },
    { role: "AXStaticText", text: "Full control" },
    { role: "AXStaticText", text: "Gateway" },
    ...version.map((text) => ({ role: "AXStaticText", text })),
    { role: "AXButton", text: "Disconnect" },
    { role: "AXStaticText", text: "operator.read 2026.1.1 elsewhere" },
  ];

  it("reads the scopes and the version from their own rows", () => {
    for (const version of [
      ["OpenClaw 2026.11.11 · protocol 4"],
      ["OpenClaw", "2026.11.11", "· protocol", "4"],
      ["OpenClaw 2026.11.11"],
    ]) {
      const rows = gatewayRows(page(version));
      expect(grantedScopes(rows)).toEqual([...REQUIRED_SCOPES]);
      expect(gatewayVersionOf(rows)).toBe("2026.11.11");
      expect(rows.Address).toBe("ws://127.0.0.1:49271");
    }
  });

  it("finds no version or scope outside their rows", () => {
    const rows = gatewayRows([
      { role: "AXStaticText", text: "2026.11.11" },
      { role: "AXStaticText", text: "operator.read, operator.write" },
      { role: "AXStaticText", text: "Gateway" },
      { role: "AXButton", text: "Disconnect" },
    ]);
    expect(gatewayVersionOf(rows)).toBeNull();
    expect(grantedScopes(rows)).toEqual([]);
  });

  it("names the conversation by its composer", () => {
    expect(composerLabel([{ role: "AXTextArea", text: "Message Juniper" }])).toBe(
      "Message Juniper",
    );
    expect(composerLabel([{ role: "AXStaticText", text: "Message Juniper" }])).toBeNull();
  });

  // The `conversation` read's shape, as the hosted probe of #1158 saw the first conversation:
  // depth, role, subrole, DOM classes and, for text, heading and composer, the words.
  const REPLY = "This is the scripted development model.";
  const row = (depth: number, role: string, subrole = "", classes = "", words = "") =>
    [depth, role, subrole, classes, words].join("\t");
  const region = (body: string[], composer = "Message Juniper") =>
    [
      row(0, "AXGroup", "AXLandmarkRegion", "conversation"),
      row(1, "AXGroup", "AXSectionHeader", "conversation-header"),
      row(2, "AXButton", "", "title-pill"),
      row(1, "AXGroup", "", "transcript-wrap"),
      ...body,
      row(1, "AXGroup", "AXSectionFooter", "composer"),
      row(2, "AXGroup", "", "composer-box"),
      row(3, "AXButton", "", "icon-button"),
      row(3, "AXTextArea", "", "composer-input", composer),
    ].join("\n");
  const empty = region([
    row(2, "AXGroup", "", "transcript"),
    row(3, "AXHeading", "", "", "Send a message to start"),
    row(4, "AXStaticText", "", "", "Send a message to start"),
  ]);
  const turn = (...texts: string[]) => [
    row(3, "AXGroup", "", "turn"),
    row(4, "AXGroup", "", "msg-unit"),
    row(5, "AXGroup", "", "bubble"),
    ...texts.flatMap((text) => [row(6, "AXGroup"), row(7, "AXStaticText", "", "", text)]),
  ];
  const transcript = (...turns: string[][]) =>
    region([
      row(2, "AXGroup", "AXLandmarkRegion", "transcript"),
      row(3, "AXHeading", "", "task-line", "Main"),
      row(4, "AXStaticText", "", "", "Main"),
      row(3, "AXGroup", "", "stamp"),
      row(4, "AXStaticText", "", "", "Today 7:25 PM"),
      ...turns.flat(),
      row(3, "AXGroup", "AXApplicationStatus", "visually-hidden"),
    ]);
  const view = (raw: string) => conversationView(raw, REPLY, FIRST_MESSAGE);
  // The reply quotes the message back, as the scripted model does.
  const replyTurn = turn(`${REPLY} It has no reply written for:`, FIRST_MESSAGE, "Send #help");

  it("reads the empty first conversation as no replies, inside its Conversation region", () => {
    expect(view(empty)).toEqual({ composer: "Message Juniper", turns: null, emptyFirst: true });
    expect(repliesIn(view(empty))).toBe(0);
    // Another empty state, or none, is not a count.
    expect(repliesIn(view(empty.replace("Send a message to start", "Nothing here yet")))).toBe(
      null,
    );
    expect(view("")).toEqual({ composer: null, turns: null, emptyFirst: false });
    // A composer outside the region's footer doesn't name the conversation.
    expect(
      view(
        [
          row(0, "AXGroup", "AXLandmarkRegion", "conversation"),
          row(1, "AXTextArea", "", "", "Message Juniper"),
        ].join("\n"),
      ).composer,
    ).toBeNull();
  });

  it("classifies each turn of the Transcript region", () => {
    const after = view(transcript(turn(FIRST_MESSAGE), replyTurn));
    expect(after).toEqual({
      composer: "Message Juniper",
      turns: ["message", "answer"],
      emptyFirst: false,
    });
    expect(repliesIn(after)).toBe(1);
    // A text of the reply outside a turn, or a Transcript that isn't the landmark, is no reply.
    const outside = transcript(turn(FIRST_MESSAGE)).replace(
      "Today 7:25 PM",
      `${REPLY} It has no reply written for:`,
    );
    expect(repliesIn(view(outside))).toBe(0);
    const notLandmark = transcript(turn(FIRST_MESSAGE), replyTurn).replace(
      "AXLandmarkRegion\ttranscript",
      "\ttranscript",
    );
    expect(view(notLandmark).turns).toBeNull();
  });

  // Each case below fails if, and only if, the rule its comment names is removed.
  const before = view(empty);
  const answered = { answeredBeforeSend: 1, answeredNow: 2 };
  const passes = (
    from: ReturnType<typeof view>,
    to: ReturnType<typeof view>,
    provider = answered,
    conversation = "Message Juniper",
  ) => replyAfterSend(from, to, conversation, provider);
  const after = view(transcript(turn(FIRST_MESSAGE), replyTurn));

  it("passes on the answer to this send in the conversation Create opened", () => {
    expect(passes(before, after)).toBe(true);
  });

  it("requires the composer Create opened before the send", () => {
    expect(passes(view(empty.replace("Message Juniper", "Message Other")), after)).toBe(false);
  });

  it("requires the composer Create opened after the reply", () => {
    const elsewhere = transcript(turn(FIRST_MESSAGE), replyTurn).replace(
      "Message Juniper",
      "Message Other",
    );
    expect(passes(before, view(elsewhere))).toBe(false);
  });

  it("requires a readable conversation before the send", () => {
    // The composer is right, but neither a Transcript nor the empty first state was read.
    const unread = view(empty.replace("Send a message to start", "Nothing here yet"));
    expect(unread.composer).toBe("Message Juniper");
    expect(passes(unread, after)).toBe(false);
  });

  it("requires a Transcript after the send", () => {
    expect(passes(before, view(empty))).toBe(false);
  });

  it("requires one reply more than before the send", () => {
    expect(passes(after, after)).toBe(false);
  });

  it("requires the sent message's turn", () => {
    expect(passes(before, view(transcript(replyTurn)))).toBe(false);
  });

  it("requires the answer after the last sent message, not an earlier one", () => {
    const pending = view(transcript(turn(FIRST_MESSAGE), replyTurn, turn(FIRST_MESSAGE)));
    expect(passes(before, pending)).toBe(false);
  });

  it("requires the reply to quote this send's message", () => {
    const unquoted = turn(`${REPLY} It has no reply written for:`, "Send #help");
    expect(view(transcript(turn(FIRST_MESSAGE), unquoted)).turns).toEqual(["message", "reply"]);
    expect(passes(before, view(transcript(turn(FIRST_MESSAGE), unquoted)))).toBe(false);
  });

  it("requires the scripted provider to have answered since the send", () => {
    expect(passes(before, after, { answeredBeforeSend: 2, answeredNow: 2 })).toBe(false);
  });
});

describe("Packaged first run artifact", () => {
  const yaml = createRequire(join(import.meta.dirname, "../apps/desktop/package.json"))(
    "js-yaml",
  ) as { load(text: string): unknown };
  const text = readFileSync(
    join(import.meta.dirname, "../.github/workflows/first-run.yml"),
    "utf8",
  );
  type Step = {
    uses?: string;
    name?: string;
    if?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, string>;
  };
  const workflow = yaml.load(text) as {
    permissions: unknown;
    on: {
      pull_request: { paths: string[] };
      push: { branches: string[]; paths: string[] };
      workflow_dispatch: unknown;
    };
    concurrency: { group: string; "cancel-in-progress": string };
    defaults: { run: { shell: string } };
    jobs: { "first-run": { steps: Step[] } };
  };
  const steps = workflow.jobs["first-run"].steps;

  it("uploads only the sanitized files, and the driver keeps raw output elsewhere", () => {
    const upload = steps.find(({ uses }) => uses?.startsWith("actions/upload-artifact@"))!;
    expect(upload.with!["if-no-files-found"]).toBe("error");
    expect(upload.with!.path!.trim().split("\n")).toEqual([
      "${{ runner.temp }}/first-run/result.json",
      "${{ runner.temp }}/first-run/*.png",
      "${{ runner.temp }}/first-run/settings-read.log",
      "${{ runner.temp }}/first-run/release-verification.txt",
    ]);
    const drive = steps.find(({ name }) => name === "Drive the packaged app")!;
    expect(drive.run!.replace(/\s+/g, " ").trim()).toBe(
      'node e2e-packaged/first-run/check.ts "$APP" "$RUNNER_TEMP/first-run" "$RUNNER_TEMP/first-run-private"',
    );
  });

  it("reads only, with no credential left on the runner and the token in one dispatch step", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(Object.keys(workflow.on).sort()).toEqual(["pull_request", "push", "workflow_dispatch"]);
    expect(steps[0]!.with).toEqual({ "persist-credentials": false });
    expect(text).not.toMatch(/secrets\.|pull_request_target/);
    const tokenSteps = steps.filter((step) => JSON.stringify(step).includes("github.token"));
    expect(tokenSteps.map(({ name, if: when, env }) => [name, when, env?.GH_TOKEN])).toEqual([
      [
        "Get and verify the published app",
        "github.event_name == 'workflow_dispatch'",
        "${{ github.token }}",
      ],
    ]);
  });

  it("checks the version before anything exports it, and hides no failure behind a pipe", () => {
    expect(workflow.defaults.run.shell).toBe("bash");
    const users = steps.filter((step) => JSON.stringify(step).includes("inputs.version"));
    expect(users.map(({ name }) => name)).toEqual(["Record what is tested"]);
    const record = users[0]!.run!;
    expect(record.indexOf("=~")).toBeLessThan(record.indexOf("FIRST_RUN_RELEASE_VERSION="));
    for (const { run } of steps) expect(run ?? "").not.toMatch(/\|\s*tee\b|spctl[^\n]*\|/);
  });

  it("walks a pull request that changes the client, the conversation or Settings, and main again on the lockfile too, in runs that are never cancelled", () => {
    const pr = workflow.on.pull_request.paths;
    expect(pr).toEqual(
      expect.arrayContaining([
        "packages/ui/src/ConnectScreen.tsx",
        "tools/dev-gateway/src/scripts.ts",
        "packages/ui/src/Settings.tsx",
        "packages/ui/src/Conversation.tsx",
        "packages/core/src/client.ts",
      ]),
    );
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.on.push.paths).toEqual([...pr, "pnpm-lock.yaml"]);
    for (const path of workflow.on.push.paths)
      expect(path.includes("*") || existsSync(join(import.meta.dirname, "..", path))).toBe(true);
    expect(workflow.concurrency).toEqual({
      group:
        "first-run-${{ github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id) }}",
      "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
    });
  });
});

describe("Published release digest", () => {
  const asset = "Clawtrate-1.2.3-beta.4-mac-arm64.zip";
  const sha = "5e8f1050ed00be1cda6cb06c661786530e64aa064b38ba34f3fe00f7405ac224";
  const release = (body: string, digest = `sha256:${sha}`) => ({
    tag_name: "v1.2.3-beta.4",
    draft: false,
    body,
    assets: [{ name: asset, digest }],
  });
  const notes = `SHA-256:\n\n- \`${asset}\`: \`${sha}\`\n- \`other.zip\`: \`${"0".repeat(64)}\`\n`;

  it("returns the digest the notes and the upload agree on", () => {
    expect(releaseDigest(release(notes), "1.2.3-beta.4", asset)).toBe(sha);
    expect(releaseDigest(release(notes.replaceAll("\n", "\r\n")), "1.2.3-beta.4", asset)).toBe(sha);
  });

  it("refuses a missing, disagreeing or unpublished digest", () => {
    expect(() => releaseDigest(release("No digests"), "1.2.3-beta.4", asset)).toThrow();
    expect(() =>
      releaseDigest(release(notes, `sha256:${"1".repeat(64)}`), "1.2.3-beta.4", asset),
    ).toThrow(/different/);
    expect(() =>
      releaseDigest({ ...release(notes), draft: true }, "1.2.3-beta.4", asset),
    ).toThrow();
    expect(() => releaseDigest(release(notes), "1.2.3-beta.5", asset)).toThrow();
  });
});

describe("Packaged first run on a slow runner (#1316)", () => {
  const timeout = () => Object.assign(new Error("fixture: timed out"), { killed: true });
  const permission = {
    id: 5,
    pid: 77,
    owner: null,
    title: "Allow",
    layer: 0,
    bounds: { X: 0, Y: 0, Width: 400, Height: 200 },
  };
  /** Stand-in lists that answer from a script, one entry per try; a function throws. */
  const commands = (windows: (string | (() => never))[], processes: (string | (() => never))[]) => {
    const calls = { windows: 0, processes: 0 };
    const next = (script: (string | (() => never))[], index: number) => {
      const step = script[Math.min(index, script.length - 1)]!;
      return new Promise<string>((resolve, reject) => {
        if (typeof step === "string") resolve(step);
        else
          try {
            step();
          } catch (error) {
            reject(error);
          }
      });
    };
    return {
      calls,
      windows: () => next(windows, calls.windows++),
      processes: () => next(processes, calls.processes++),
    };
  };
  const fail = () => {
    throw timeout();
  };
  const broken = () => {
    throw new Error("fixture: osascript failed");
  };
  const noPause = { wait: async () => {} };

  it("never turns a failed sample into an empty one: it fails after its last try", async () => {
    const lists = commands([fail], ["1 launchd"]);
    const sampler = createSampler(lists, noPause);
    const failure = await sampler.sample(1).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ObservationError);
    expect((failure as ObservationError).failure).toBe("window-list-timeout");
    // Four tries, both lists each time.
    expect(lists.calls).toEqual({ windows: 4, processes: 4 });
    expect(sampler.lists()).toEqual({ retries: 3, failure: "window-list-timeout" });
  });

  it("takes both lists again on a retry, so a window opened meanwhile has its owner (a)", async () => {
    // The first window list times out; by the second try a permission window has opened, and
    // only a process list taken at that moment names the process that owns it.
    const lists = commands(
      [fail, JSON.stringify([permission])],
      ["1 launchd", "1 launchd\n77 /System/Library/CoreServices/UserNotificationCenter"],
    );
    const seen = await createSampler(lists, noPause).sample(1);
    expect(lists.calls).toEqual({ windows: 2, processes: 2 });
    expect(seen.elements).toEqual([
      {
        role: "SystemPermissionWindow",
        text: "macOS permission window owned by UserNotificationCenter: Allow",
      },
    ]);
  });

  it("reads around a picture with one try, so a window that closes during a retry withholds it (b)", async () => {
    // At the read after the capture the window list times out while a permission window is up;
    // a retry would find it closed and approve the picture.
    const lists = commands([fail, "[]"], ["1 launchd\n77 UserNotificationCenter"]);
    const sampler = createSampler(lists, noPause);
    const after = await sampler.sample(1, { retry: false }).then(
      (seen) => seen.elements,
      () => null,
    );
    expect(after).toBeNull();
    expect(lists.calls.windows).toBe(1);
    expect(pictureDecision(picker, after, true).withheld).toBe("read-failed");
    // A read around a picture is not the walk's loss: the public word stays for a walk's sample.
    expect(sampler.lists()).toEqual({ retries: 0, failure: null });
    // The wiring: the walk's reads retry, the reads around a picture don't.
    const check = readFileSync("e2e-packaged/first-run/check.ts", "utf8");
    const readElements = check.slice(check.indexOf("async function readElements"));
    expect(readElements.slice(0, readElements.indexOf("\n}\n"))).toMatch(/\{ retry: false \}/);
    const sample = check.slice(check.indexOf("async function sample("));
    // A walk's sample that failed every try stops the walk; it never becomes an empty list.
    expect(sample.slice(0, sample.indexOf("\n}\n"))).toMatch(
      /catch \(error\) \{\n\s+throw new Stop\("system-observation-failed", show\(error\)\);\n\s+\}/,
    );
    expect(sample.slice(0, sample.indexOf("\n}\n"))).toMatch(
      /system\.sample\(active\.step as Step, child\?\.pid, atStep\)/,
    );
    const observation = readFileSync("e2e-packaged/first-run/system-observation.ts", "utf8");
    const observed = observation.slice(observation.indexOf("  async function sample("));
    const body = observed.slice(0, observed.indexOf("\n  }\n"));
    expect(body).toContain("await sampler.sample(appPid, { retry });");
    // Nothing between the sampler and the walk turns a failure into a result.
    expect(body).not.toMatch(/catch|try \{/);
  });

  it("pauses 2, 4 and 8 s between tries, and names the list it lost in fixed words", async () => {
    const waits: number[] = [];
    const lists = commands([broken, broken, broken, "[]"], ["1 launchd"]);
    const sampler = createSampler(lists, { wait: async (ms) => waits.push(ms) });
    expect((await sampler.sample(1)).elements).toEqual([]);
    expect(waits).toEqual([...OBSERVATION_PAUSES_MS]);
    expect(OBSERVATION_PAUSES_MS).toEqual([2_000, 4_000, 8_000]);
    const processes = createSampler(commands(["[]"], [broken]), noPause);
    expect(
      ((await processes.sample(1).catch((error: unknown) => error)) as ObservationError).failure,
    ).toBe("process-list-failed");
    expect(processes.lists().failure).toBe("process-list-failed");
  });

  it("starts no pause past the walk's deadline", async () => {
    let clock = 0;
    const lists = commands([fail], ["1 launchd"]);
    const sampler = createSampler(lists, {
      now: () => clock,
      until: () => 5_000,
      wait: async (ms) => (clock += ms),
    });
    await expect(sampler.sample(1)).rejects.toBeInstanceOf(ObservationError);
    // Tried at 0 s and after the 2 s pause; a 4 s pause would end past 5 s.
    expect(lists.calls.windows).toBe(2);
    // The walk's budget leaves time for the job's setup (about 3 minutes so far) and the upload.
    expect(WALK_BUDGET_MS + 6 * 60_000).toBeLessThanOrEqual(30 * 60_000);
    expect(RESULT_RESERVE_MS).toBeGreaterThanOrEqual(60_000);
    expect(readFileSync("e2e-packaged/first-run/check.ts", "utf8")).toContain(
      'throw new Stop("walk-out-of-time"',
    );
  });

  it("publishes what the sampler tried again, and the list it lost, as fixed words only", () => {
    const raw = rawResult();
    expect(assertPublic(publicResult(raw)).systemObservation).toEqual({
      retries: 0,
      failure: null,
    });
    for (const failure of OBSERVATION_FAILURES) {
      raw.systemObservation = { retries: 3, failure };
      expect(assertPublic(publicResult(raw)).systemObservation).toEqual({ retries: 3, failure });
    }
    raw.systemObservation = { retries: 3, failure: seeded("osascript timed out") };
    const published = assertPublic(publicResult(raw));
    expect(published.systemObservation).toEqual({ retries: 3, failure: null });
    for (const value of SEEDED) expect(JSON.stringify(published)).not.toContain(value);
    raw.steps[5]!.outcome = "walk-out-of-time";
    expect(assertPublic(publicResult(raw)).steps[5]!.outcome).toBe("walk-out-of-time");
  });

  /** A stand-in writer: nothing is started or signalled; `kill` only records and may close it. */
  class StandInWriter extends EventEmitter {
    pid: number | undefined = 4242;
    kills: string[] = [];
    closed = false;
    written = "";
    closesOn: string[];
    stdin = Object.assign(new EventEmitter(), { end: (data: string) => (this.written = data) });
    stderr = new EventEmitter();
    constructor(closesOn: string[] = []) {
      super();
      this.closesOn = closesOn;
    }
    kill(signal: NodeJS.Signals = "SIGTERM") {
      this.kills.push(signal);
      if (this.closesOn.includes(signal)) this.close(null, signal);
      return true;
    }
    close(code: number | null, signal: string | null = null) {
      this.closed = true;
      setImmediate(() => this.emit("close", code, signal));
    }
  }
  const asWriter = (writer: StandInWriter) => writer as unknown as Writer;
  /** A real, short pause: the stand-in writer closes on the next turn of the event loop. */
  const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const live = () => new AbortController().signal;

  it("settles a try only after its writer closed, ending it through its own handle on a broken pipe", async () => {
    const writer = new StandInWriter(["SIGKILL"]);
    const done = writeOnce(() => asWriter(writer), "key\n", 60_000, live(), tick, 20);
    writer.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    const failure = await done.catch((error: unknown) => error as Error);
    expect((failure as Error).message).toMatch(/input broke/);
    expect(writer.kills).toEqual(["SIGTERM", "SIGKILL"]);
    expect(writer.closed).toBe(true);
  });

  it("stops retrying when a writer will not end, and starts no second one", async () => {
    const writers: StandInWriter[] = [];
    const failure = await saveWithPatience(
      (left, signal) => {
        const writer = new StandInWriter([]);
        writers.push(writer);
        const done = writeOnce(() => asWriter(writer), "key\n", left, signal, tick, 20);
        writer.stdin.emit("error", new Error("write EPIPE"));
        return done;
      },
      ACCOUNT_SAVE_PATIENCE_MS,
      () => {},
      { wait: async () => {} },
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WriterWouldNotEnd);
    expect(writers).toHaveLength(1);
    expect(writers[0]!.kills).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("starts the next try only after the failed writer closed, and saves once", async () => {
    const order: string[] = [];
    let n = 0;
    const tries = await saveWithPatience(
      (left, signal) => {
        n += 1;
        const writer = new StandInWriter(["SIGTERM"]);
        const id = n;
        order.push(`start ${id}`);
        writer.on("close", () => order.push(`closed ${id}`));
        const done = writeOnce(() => asWriter(writer), "key\n", left, signal, tick, 20);
        if (id === 1) writer.stdin.emit("error", new Error("write EPIPE"));
        else writer.close(0);
        return done;
      },
      ACCOUNT_SAVE_PATIENCE_MS,
      () => order.push("pause"),
      { wait: async () => {} },
    );
    expect(tries).toBe(2);
    expect(order).toEqual(["start 1", "closed 1", "pause", "start 2", "closed 2"]);
  });

  it("cancels the save when the walk stops waiting, and returns once its writer closed", async () => {
    const cancel = new AbortController();
    const writer = new StandInWriter(["SIGTERM"]);
    const saving = saveWithPatience(
      (left, signal) => writeOnce(() => asWriter(writer), "key\n", left, signal, tick, 20),
      ACCOUNT_SAVE_PATIENCE_MS,
      () => {},
      { signal: cancel.signal, wait: async () => {} },
    );
    await new Promise((resolve) => setImmediate(resolve));
    cancel.abort();
    await expect(saving).rejects.toBeInstanceOf(SaveCancelled);
    expect([writer.kills, writer.closed]).toEqual([["SIGTERM"], true]);
    const check = readFileSync("e2e-packaged/first-run/check.ts", "utf8");
    expect(check).toMatch(
      /cancel\.abort\(\);\n\s+await saving\.catch\(\(\) => undefined\);\n\s+throw error;/,
    );
    const provider = readFileSync("e2e-packaged/first-run/provider.ts", "utf8");
    expect(provider).toContain("return writeOnce(");
    expect(provider).toContain("{ signal },");
    expect(provider).not.toContain("timeout:");
  });

  it("keeps trying the save while it fails, each try with only the time left, and never after it succeeds", async () => {
    let clock = 0;
    let calls = 0;
    const given: number[] = [];
    let retries = 0;
    const tries = await saveWithPatience(
      async (left) => {
        calls += 1;
        given.push(left);
        clock += 10_000;
        if (calls < 4) throw new Error("the auth store lock may be busy");
      },
      ACCOUNT_SAVE_PATIENCE_MS,
      () => (retries += 1),
      { now: () => clock, wait: async (ms) => (clock += ms) },
    );
    expect([tries, calls, retries]).toEqual([4, 4, 3]);
    expect(given).toEqual([150_000, 138_000, 126_000, 114_000]);
  });

  it("checks the deadline again before the last try, and gives up when the walk's wait is over", async () => {
    // A try fails at 140 s; the 2 s pause oversleeps to 148 s on a loaded runner. With 2 s left,
    // no further try is started.
    let clock = 0;
    const given: number[] = [];
    const failure = await saveWithPatience(
      async (left) => {
        given.push(left);
        // A second try would save: only the deadline's recheck keeps it from starting.
        if (given.length > 1) return;
        clock = 140_000;
        throw new Error("OpenClaw did not save the scripted account (exit 1)");
      },
      ACCOUNT_SAVE_PATIENCE_MS,
      () => {},
      { now: () => clock, wait: async () => (clock = 148_000) },
    ).catch((error: unknown) => error as Error);
    expect((failure as Error).message).toBe("The account save ran out of time before try 2.");
    expect(given).toEqual([150_000]);
    // Without the pause oversleeping, it gives up once a pause and a try no longer fit.
    let late = 0;
    let calls = 0;
    const out = await saveWithPatience(
      async () => {
        calls += 1;
        late += 20_000;
        throw new Error("exit 1");
      },
      ACCOUNT_SAVE_PATIENCE_MS,
      () => {},
      { now: () => late, wait: async (ms) => (late += ms) },
    ).catch((error: unknown) => error as Error);
    expect((out as Error).message).toMatch(
      /^The account save failed 7 times; last: Error: exit 1$/,
    );
    expect([calls, late <= ACCOUNT_SAVE_PATIENCE_MS + ACCOUNT_SAVE_LEAST_TRY_MS]).toEqual([
      7,
      true,
    ]);
    expect(ACCOUNT_SAVE_PATIENCE_MS).toBeGreaterThanOrEqual(3 * FIRST_BOT_RECONNECT_WAIT_MS);
    const check = readFileSync("e2e-packaged/first-run/check.ts", "utf8");
    expect(check).toContain(
      "await waitForGatewayReturn(performance.now() + ACCOUNT_SAVE_PATIENCE_MS);",
    );
    expect(check).toContain('throw new Stop("account-saved-after-reconnect"');
  });

  it("publishes how many tries the account save took, and that it was tried again", () => {
    const raw = rawResult();
    raw.accountTiming.saveTries = 3;
    raw.trace.push({
      kind: "fixture",
      text: "account-save-retried",
      seconds: 122,
      step: "configure-scripted-provider",
    });
    const published = assertPublic(publicResult(raw));
    expect(published.accountTiming.saveTries).toBe(3);
    expect(published.trace.at(-1)).toMatchObject({ kind: "fixture", id: "account-save-retried" });
  });
});

describe("The this-Mac phase's account of the app's set-up", () => {
  it("keeps the set-up's fixed words after the step began, and nothing else of the app's output", () => {
    const before = "[core] this-mac: the row's press starts the set-up\n";
    const output = [
      before,
      "[core] this-mac: the helper reads Screen Recording as granted\n",
      "[core] this-mac: ws://127.0.0.1:18789 token abc\n",
      "[core] Could not reconnect to the gateway; trying again.\n",
      "noise [core] this-mac: the node's socket opened\n",
      "[core] this-mac: the node's socket opened\n",
      "[core] this-mac: the node's socket closed before the gateway answered: by the node, code 1008, its connect not sent\n",
      "[core] this-mac: the node's socket closed before the gateway answered: by ws://127.0.0.1\n",
    ].join("");
    expect(appNotes(output, before.length)).toEqual([
      "the helper reads Screen Recording as granted",
      "the node's socket opened",
      "the node's socket closed before the gateway answered: by the node, code 1008, its connect not sent",
    ]);
  });
});

describe("The this-Mac phase's read of the row", () => {
  it("takes the row's word from its button's name, the only place Accessibility gives it", () => {
    // ThisMacRow.tsx names its button "<name>, <word>"; the word on screen is not its own element.
    expect(
      rowWordOf([
        { role: "AXButton", text: "Show work panel" },
        { role: "AXButton", text: "Clawtrate on this Mac, awake" },
      ]),
    ).toBe("awake");
    expect(rowWordOf([{ role: "AXStaticText", text: "Awake" }])).toBeNull();
  });
});

describe("The this-Mac phase's account of a bot's use of the computer", () => {
  const sent = "#computer 700 400 860 480";

  it("reads the conversation after the step's own message, in fixed terms", () => {
    expect(conversationFacts("This is the scripted development model.", sent)).toEqual({
      messageShown: false,
      computerStep: null,
      runLine: null,
      runEnded: null,
    });
    // An earlier run's words before the message don't count for this one.
    const earlier = "Used the computer: 5 calls.";
    expect(conversationFacts(`${earlier} ${sent} Using the computer`, sent)).toEqual({
      messageShown: true,
      computerStep: "using",
      runLine: null,
      runEnded: null,
    });
    expect(
      conversationFacts(`${sent} Used the computer The screenshot had no size.`, sent),
    ).toEqual({
      messageShown: true,
      computerStep: "used",
      runLine: null,
      runEnded: "no screenshot size",
    });
    // An ended run's cards fold under its line, which keeps the counts.
    expect(
      conversationFacts(
        `${sent}\n3\tAXStaticText\t\t\tThe computer refused: …\n4\tAXGroup\t\t\tWorked for 3s · 5 actions · 4 failed`,
        sent,
      ),
    ).toMatchObject({
      computerStep: null,
      runLine: { actions: 5, failed: 4 },
      runEnded: "refused",
    });
    expect(conversationFacts(`${sent} Used the computer: 5 calls.`, sent).runEnded).toBe("used");
  });

  it("keeps the scripted model's record only in its fixed terms", () => {
    const turn = {
      requests: 2,
      computerOffered: false,
      results: ["answered"],
      lastAnswer: "other",
    };
    expect(modelSawOf(turn)).toEqual(turn);
    expect(modelSawOf({ ...turn, results: ["COMPUTER_REFUSED: that point"] })).toBeNull();
    expect(modelSawOf({ ...turn, lastAnswer: "Used the computer" })).toBeNull();
    expect(modelSawOf(null)).toBeNull();
  });
});

describe("The this-Mac phase's account of the app's windows", () => {
  const screen = { width: 1920, height: 1080 };
  const box = (X: number, Y: number, Width: number, Height: number) => ({ X, Y, Width, Height });
  const ids = { app: 10, testWindow: 20, frontmost: 10, settings: false };

  it("takes the app in front from the system, never from the order of the window list", () => {
    const app = { pid: 10, layer: 0, bounds: box(0, 25, 900, 560) };
    const test = { pid: 20, layer: 0, bounds: box(16, 601, 328, 200) };
    // The test window first in the list while Clawtrate is the active app, and the reverse.
    expect(windowFacts([test, app], ids, screen, true).frontmost).toBe("Clawtrate");
    expect(windowFacts([app, test], { ...ids, frontmost: 20 }, screen, true).frontmost).toBe(
      "the test window",
    );
  });

  it("names the main window, the app's windows, what is in front and what covers it", () => {
    // The window server lists windows front to back; the menu bar is a layer of its own.
    const list = [
      { pid: 1, layer: 25, bounds: box(0, 0, 1920, 25) },
      { pid: 10, layer: 0, bounds: box(800, 900, 300, 40) },
      { pid: 20, layer: 0, bounds: box(1190, 324, 615, 280) },
      { pid: 10, layer: 0, bounds: box(0, 25, 1114, 1020) },
      { pid: 30, layer: 0, bounds: box(100, 100, 400, 300) },
    ];
    expect(windowFacts(list, ids, screen, true)).toEqual({
      appAlive: true,
      frontmost: "Clawtrate",
      appWindows: 2,
      mainWindow: { width: 1114, height: 1020, onScreen: true },
      coveredBy: [],
      // That list's 300 by 40 window of the app's is the pill.
      pillUp: true,
    });
    // The pill, above every ordinary window: named as such, never taken for the app's window.
    const withPill = [{ pid: 10, layer: 1000, bounds: box(362, 37, 300, 40) }, ...list];
    expect(windowFacts(withPill, ids, screen, true)).toMatchObject({
      pillUp: true,
      mainWindow: { width: 1114, height: 1020 },
    });
    const covered = [list[4]!, ...list.slice(0, 4)];
    expect(
      windowFacts(covered, { ...ids, frontmost: 30, settings: true }, screen, true),
    ).toMatchObject({ frontmost: "System Settings", coveredBy: ["another app"] });
    expect(windowFacts([], { ...ids, frontmost: null }, screen, false)).toEqual({
      appAlive: false,
      frontmost: null,
      appWindows: 0,
      mainWindow: null,
      coveredBy: [],
      pillUp: false,
    });
  });
});

describe("The this-Mac phase's messages to the scripted computer scenarios", () => {
  /** The scripted model's first answer to a message, as the gateway would send it. */
  const answer = (text: string) =>
    planReply(
      [
        { role: "system", content: "Runtime: agent=juniper | session=agent:juniper:main" },
        { role: "user", content: text },
      ],
      new Set(["computer"]),
    );

  it("parse to the points the scenario needs: its first answer is the screenshot", () => {
    for (const message of [
      computerMessage("#computer", [700, 400, 860, 480]),
      computerMessage("#computer-hold", [700, 400, 860, 480]),
      computerMessage("#computer", [500, 980, 500, 980]),
    ]) {
      expect(message).not.toMatch(/\d \d/);
      expect(answer(message)).toMatchObject([
        { kind: "tool", name: "computer", arguments: { action: "screenshot" } },
      ]);
    }
    // As the hosted Mac changed spaced points: the scenario asks for them again.
    expect(answer("#computer. 700 400 860480")).toMatchObject([
      { kind: "text", text: expect.stringMatching(/^Name the points/) },
    ]);
    // A period macOS may add after the marker leaves comma-joined points whole.
    expect(answer("#computer. 700,400,860,480")[0]).toMatchObject({ kind: "tool" });
  });

  it("are found in the conversation's dump once sent as typed, and not when changed", () => {
    const message = computerMessage("#computer", [700, 400, 860, 480]);
    const dump = (words: string) =>
      ["0\tAXGroup\tAXLandmarkRegion\tconversation\t", `3\tAXStaticText\t\t\t${words}`].join("\n");
    expect(conversationFacts(dump(message), message).messageShown).toBe(true);
    expect(conversationFacts(dump("#computer. 700,400,860480"), message).messageShown).toBe(false);
  });
});

describe("The this-Mac phase's geometry", () => {
  const box = (X: number, Y: number, Width: number, Height: number) => ({ X, Y, Width, Height });
  const screen = { width: 1280, height: 800 };
  /** The app's window at the visible area's top left, at its minimum (900 by 560). */
  const app = box(0, 25, 900, 560);

  it("finds no point for the bot where the app's window covers the test window", () => {
    // As the hosted Mac had them before: the app kept 900 over the test window's left part.
    const covered = box(794, 240, 130, 208);
    expect(overlaps(box(0, 25, 900, 686), covered)).toBe(true);
    expect(pointsIn(covered, [box(0, 25, 900, 686)], screen)).toBeNull();
  });

  it("fits a small test window to the right of the app's when that strip is wide enough", () => {
    const place = placeFor(app, box(0, 25, 1280, 705))!;
    expect(place.arrangement).toBe("beside");
    expect(place.box).toEqual({ X: 916, Y: 41, Width: 320, Height: 160 });
    expect(overlaps(app, place.box)).toBe(false);
    const points = pointsIn(place.box, [app], screen)!;
    for (const [mx, my] of [points.slice(0, 2), points.slice(2)] as [number, number][]) {
      const x = (mx / 1000) * screen.width;
      const y = (my / 1000) * screen.height;
      expect(x).toBeGreaterThan(place.box.X);
      expect(x).toBeLessThan(place.box.X + place.box.Width);
      expect(y).toBeGreaterThan(place.box.Y);
      expect(y).toBeLessThan(place.box.Y + place.box.Height);
    }
  });

  it("puts it below the app's on a screen too narrow beside it, above the Dock", () => {
    const small = { width: 1024, height: 768 };
    // The visible area ends where the Dock begins.
    const visible = box(0, 25, 1024, 673);
    const place = placeFor(app, visible)!;
    expect(place.arrangement).toBe("below");
    expect(place.box.Y).toBeGreaterThanOrEqual(app.Y + app.Height);
    expect(place.box.Y + place.box.Height).toBeLessThanOrEqual(visible.Y + visible.Height);
    expect(pointsIn(place.box, [app], small)).not.toBeNull();
  });

  it("takes the points from the test window's visible part, never under the Dock", () => {
    // As the hosted Mac had them: 1024 by 768, visible to 711; the test window kept 328 by 200.
    const hosted = { width: 1024, height: 768 };
    const visible = box(0, 25, 1024, 686);
    const test = box(16, 601, 328, 200);
    const part = within(test, visible)!;
    expect(part).toEqual(box(16, 601, 328, 110));
    const points = pointsIn(part, [app], hosted)!;
    for (const my of [points[1]!, points[3]!])
      expect((my / 1000) * hosted.height).toBeLessThan(visible.Y + visible.Height);
    // The points the hosted run gave were under the visible area's bottom.
    expect((939 / 1000) * hosted.height).toBeGreaterThan(visible.Y + visible.Height);
  });

  it("says there is no room when the app's window fills the visible area", () => {
    expect(placeFor(box(0, 25, 1024, 690), box(0, 25, 1024, 700))).toBeNull();
  });
});

describe("The this-Mac phase's failure record in fixed words (review B4)", () => {
  it("keeps a heading only when the walk knows it", () => {
    expect(headingWords("Make your first bot")).toBe("Make your first bot");
    expect(headingWords("Where Juniper works")).toBe("Where the bot works");
    expect(headingWords("Notes about a person's private folder")).toBe("another heading");
    expect(headingWords(null)).toBeNull();
  });
});
