import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FULL_SCOPES } from "../packages/core/src/scopes.ts";
import {
  assertPublic,
  FIRST_MESSAGE,
  publicResult,
  screenOf,
  type RawResult,
} from "../e2e-packaged/first-run/public-result.ts";
import { releaseDigest } from "../e2e-packaged/first-run/release-digest.ts";
import {
  settingsReadCounts,
  settingsReadLog,
} from "../e2e-packaged/first-run/settings-read-log.ts";
import {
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
    screenScreenshot: "step-screen.png",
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
      screenScreenshot: `0${index + 1}-${step}-screen.png`,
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
    scopes: { inspected: true, seen: [...FULL_SCOPES, TOKEN, EMAIL] },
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
    accountTiming: { configAt: 120, savedAt: 121, connectedAt: 125, savedBeforeConnected: true },
    pressCounts: { person: 4, inspection: 2, fixture: 0 },
    accessibility: { rereads: 1, recovered: 1 },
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
    expect(result.scopes).toEqual({ status: "verified", granted: [...FULL_SCOPES] });
    expect(result.diagnostics.permissionWindowOwners).toEqual(["UserNotificationCenter", "other"]);
    expect(result.timings).toMatchObject({ installEndToWorkspace: 30, workspaceToReply: 60 });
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
    raw.gatewayVersion.reported = "2026.11.11";
    expect(publicResult(raw).verdict).toBe("failed");
    raw.gatewayVersion = { reported: seeded("OpenClaw"), expected: null };
    expect(publicResult(raw)).toMatchObject({
      verdict: "failed",
      gatewayVersion: { reported: null, matches: null },
    });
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
      assertPublic({ ...result, settingsReads: { ...result.settingsReads, lines: [value] } }),
    ).toThrow(/unlisted value/);
    expect(() => assertPublic({ ...result, extra: { note: value } })).toThrow(/unlisted value/);
  });

  it("rejects a commit-shaped token outside the commit fields", () => {
    const result = publicResult(rawResult());
    expect(() => assertPublic({ ...result, failure: COMMIT })).toThrow(/unlisted value/);
  });

  it("names known headings and nothing else", () => {
    expect(screenOf("Make your first bot")).toBe("make-your-first-bot");
    expect(screenOf("Checking this account…")).toBe("checking-account");
    expect(screenOf("OpenClaw settings found for work")).toBe("unlisted");
    for (const value of SEEDED) expect(screenOf(value)).toBe("unlisted");
  });
});

describe("Packaged first run artifact", () => {
  const yaml = createRequire(join(import.meta.dirname, "../apps/desktop/package.json"))(
    "js-yaml",
  ) as { load(text: string): unknown };
  const workflow = yaml.load(
    readFileSync(join(import.meta.dirname, "../.github/workflows/first-run.yml"), "utf8"),
  ) as {
    permissions: unknown;
    on: Record<string, unknown>;
    jobs: {
      "first-run": {
        steps: { uses?: string; name?: string; run?: string; with?: Record<string, string> }[];
      };
    };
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

  it("reads only, with no credential left on the runner and no secret", () => {
    const text = readFileSync(
      join(import.meta.dirname, "../.github/workflows/first-run.yml"),
      "utf8",
    );
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(Object.keys(workflow.on).sort()).toEqual(["pull_request", "workflow_dispatch"]);
    expect(steps[0]!.with).toEqual({ "persist-credentials": false });
    expect(text).not.toMatch(/secrets\.|github\.token|pull_request_target/);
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
