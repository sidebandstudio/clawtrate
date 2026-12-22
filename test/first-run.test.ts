import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computerLinkIdle } from "../e2e-packaged/first-run/computer.ts";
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
  pictureDecision,
  privateText,
  REQUIRED_SCOPES,
  screenOf,
} from "../e2e-packaged/first-run/screens.ts";
import { reached, tracked } from "./ci-gate.ts";
import { tempDir } from "./temp-dir.ts";
import { RESULT_RESERVE_MS, WALK_BUDGET_MS } from "../e2e-packaged/first-run/patience.ts";
import {
  createSampler,
  OBSERVATION_FAILURES,
  OBSERVATION_PAUSES_MS,
  ObservationError,
} from "../e2e-packaged/first-run/sampler.ts";
import { windowReads } from "../e2e-packaged/first-run/system-observation.ts";
import { releaseDigest } from "../e2e-packaged/first-run/release-digest.ts";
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

it("F-143: the first run finds the packaged computer link present but unloaded in the app it started", () => {
  const app = realpathSync(tempDir("first-run-computer-"));
  const helpers = join(app, "Contents", "Helpers");
  mkdirSync(helpers, { recursive: true });
  const link = join(helpers, "ClawtrateLink.node");
  const haptics = join(helpers, "ClawtrateHaptics.node");
  const listing = (pid: number) => `p${pid}\nn${haptics}\n`;
  expect(computerLinkIdle(app, 73, listing)).toBe(false);
  writeFileSync(link, "fixture");
  expect(computerLinkIdle(app, 73, listing)).toBe(true);
  expect(computerLinkIdle(app, 73, () => "")).toBe(false);
  expect(computerLinkIdle(app, 73, () => "p73\n")).toBe(false);
  expect(computerLinkIdle(app, 73, () => listing(17))).toBe(false);
  expect(computerLinkIdle(app, 73, () => listing(73) + `n${link}\n`)).toBe(false);
});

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
    // A failed startup check gives a fixed reason without any process or file details.
    for (const outcome of [
      "connect-screen-on-engine",
      "engine-not-running",
      "computer-link-not-idle",
    ]) {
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

  it("names the conversation by its composer", () => {
    expect(composerLabel([{ role: "AXTextArea", text: "Message Juniper" }])).toBe(
      "Message Juniper",
    );
    expect(composerLabel([{ role: "AXStaticText", text: "Message Juniper" }])).toBeNull();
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

  it("walks a pull request that changes the desktop app, engine or core UI, and main again on the lockfile too, in runs that are never cancelled", () => {
    const pr = workflow.on.pull_request.paths;
    expect(pr).toEqual(
      expect.arrayContaining([
        "apps/desktop/src/main/**",
        "apps/desktop/src/engine/**",
        "packages/engine/**",
        "packages/ui/src/Shell.tsx",
        "packages/ui/src/Settings.tsx",
        "packages/ui/src/Conversation.tsx",
      ]),
    );
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(pr.indexOf("!packages/engine/test/**")).toBeGreaterThan(
      pr.indexOf("packages/engine/**"),
    );
    const walk = reached(tracked("e2e-packaged/first-run"), { packages: true });
    expect([...walk].filter((file) => file.startsWith("packages/engine/test/"))).toEqual([]);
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

  it("#1551: a window reply that is not a list retries both reads and reports a lasting failure", async () => {
    const lists = commands(["null", JSON.stringify([permission])], ["", "77 CoreServicesUIAgent"]);
    const sampler = createSampler(lists, noPause);
    expect((await sampler.sample(1)).alerts).toHaveLength(1);
    expect(lists.calls).toEqual({ windows: 2, processes: 2 });
    expect(sampler.lists()).toEqual({ retries: 1, failure: null });

    const invalid = createSampler(commands(["{}"], [""]), noPause);
    await expect(invalid.sample(1)).rejects.toMatchObject({ failure: "window-list-failed" });
    expect(invalid.lists()).toEqual({ retries: 3, failure: "window-list-failed" });
  });

  it("#1551: a late wake keeps the last failure and starts no sample past the deadline", async () => {
    const lists = commands([fail, "[]"], [""]);
    let now = 0;
    const sampler = createSampler(lists, {
      now: () => now,
      until: () => 3_000,
      wait: async () => {
        now = 3_000;
      },
    });
    await expect(sampler.sample(1)).rejects.toMatchObject({ failure: "window-list-timeout" });
    expect(lists.calls).toEqual({ windows: 1, processes: 1 });
    expect(sampler.lists()).toEqual({ retries: 0, failure: "window-list-timeout" });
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
    const recorded: (string | undefined)[] = [];
    const reads = windowReads(sampler, (_, step) => recorded.push(step));
    const after = await reads.forPicture(1).catch(() => null);
    expect(recorded).toEqual([]);
    expect(after).toBeNull();
    expect(lists.calls.windows).toBe(1);
    expect(pictureDecision(picker, after, true).withheld).toBe("read-failed");
    // A read around a picture is not the walk's loss: the public word stays for a walk's sample.
    expect(sampler.lists()).toEqual({ retries: 0, failure: null });
    // This read may be used on the next step, never to clear the picture.
    expect(await reads.sample(1, "opens-on-engine")).toEqual([]);
    expect(recorded).toEqual(["opens-on-engine"]);
  });

  it("#1551: a walk retries failed reads and records only complete steps", async () => {
    const lists = commands([fail, "[]", broken], ["1 launchd"]);
    const sampler = createSampler(lists, noPause);
    const recorded: (string | undefined)[] = [];
    const reads = windowReads(sampler, (_, step) => recorded.push(step));
    expect(await reads.sample(1, "clean-mac")).toEqual([]);
    expect(lists.calls).toEqual({ windows: 2, processes: 2 });
    await expect(reads.sample(1, "opens-on-engine")).rejects.toBeInstanceOf(ObservationError);
    expect(recorded).toEqual(["clean-mac"]);
    expect(sampler.lists()).toEqual({ retries: 4, failure: "window-list-failed" });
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
