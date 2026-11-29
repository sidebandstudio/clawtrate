import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import {
  emptySaveRecord,
  saveDuringRestart,
  saveFailure,
  watchGatewayProcess,
} from "../e2e-packaged/first-run/account-save.ts";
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
    accountSave: {
      saved: true,
      attempts: 2,
      totalMs: 6400,
      status: 0,
      signal: null,
      ms: 2900,
      failure: null,
      leadMs: 3100,
      tries: [
        { startedAt: -6200, endedAt: -3100, failure: "gateway-owns-state" },
        { startedAt: -3000, endedAt: 3300, failure: null },
      ],
      gatewayProcess: { oldLastSeenAt: 250, newFirstSeenAt: 4500, samples: 30 },
    },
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

describe("Packaged first run account save", () => {
  // The refusal OpenClaw 2026.11.10 and 2026.11.11 print while a gateway owns the state.
  const REFUSAL =
    "--profile-id is not supported by models.authSetApiKey. Omit --profile-id to use the Gateway's API-key profile, or stop the Gateway through its service owner and rerun this command.";
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A gateway that gives up its state for `gap` ms after the config write, and a command that
   * takes `lead` ms to look at the owner and ends as it looks. The app sees Connected at
   * `connected` ms after the config write.
   */
  function restart(options: {
    lead: number;
    gap: [number, number];
    connected: number;
    maxRunning?: number;
    waitForReturn?: () => Promise<number>;
  }) {
    const t0 = Date.now();
    const now = () => Date.now() - t0;
    let configAt: number | null = null;
    let running = 0;
    let mostRunning = 0;
    const started: number[] = [];
    const record = emptySaveRecord();
    const done = saveDuringRestart({
      attempt: async () => {
        started.push(now());
        running += 1;
        mostRunning = Math.max(mostRunning, running);
        await wait(options.lead);
        running -= 1;
        const since = configAt === null ? -Infinity : now() - configAt;
        const free = since >= options.gap[0] && since < options.gap[1];
        return free
          ? { status: 0, signal: null, ms: options.lead, failure: null }
          : { status: 1, signal: null, ms: options.lead, failure: "gateway-owns-state" };
      },
      applyConfig: () => {
        configAt = now();
      },
      waitForReturn:
        options.waitForReturn ??
        (async () => {
          await wait(options.connected);
          return now();
        }),
      now,
      record,
      ...(options.maxRunning === undefined ? {} : { maxRunning: options.maxRunning }),
    });
    return {
      record,
      started,
      configAt: () => configAt!,
      mostRunning: () => mostRunning,
      settle: async () => {
        void done.catch(() => undefined);
        await vi.advanceTimersByTimeAsync(120_000);
        return done;
      },
    };
  }

  it("lands a look in a short gap a slow command would miss one attempt after another", async () => {
    // Four seconds from a command's start to its look; the state is free for 0.8 s, from 1.8 s.
    const scenario = { lead: 4000, gap: [1800, 2600] as [number, number], connected: 6000 };
    const stream = restart(scenario);
    const result = await stream.settle();
    expect(result).toMatchObject({ stop: null });
    expect(result.savedAt! - stream.configAt()).toBe(2000);
    expect(stream.record).toMatchObject({
      saved: true,
      leadMs: 4000,
      status: 0,
      failure: null,
    });
    // The lead was refused by the running gateway, and that is not a failure.
    expect(stream.record.tries[0]).toEqual({
      startedAt: -8000,
      endedAt: -4000,
      failure: "gateway-owns-state",
    });
    expect(stream.record.tries).toContainEqual({ startedAt: -2000, endedAt: 2000, failure: null });
    // The first save ends the stream.
    for (const at of stream.started) expect(at).toBeLessThanOrEqual(result.savedAt!);
    // One after another, the same runner misses the gap.
    const oneByOne = restart({ ...scenario, maxRunning: 1 });
    expect(await oneByOne.settle()).toMatchObject({ stop: "account-save-failed" });
  });

  it("runs at most three attempts at once, starts none after Connected, and keeps the numbers", async () => {
    const save = restart({ lead: 10_000, gap: [0, 0], connected: 9000 });
    const result = await save.settle();
    expect(result).toMatchObject({ stop: "account-save-failed", savedAt: null });
    expect(save.mostRunning()).toBe(3);
    const connected = result.connectedAt - save.configAt();
    expect(connected).toBe(9000);
    for (const { startedAt } of save.record.tries) expect(startedAt).toBeLessThan(connected);
    expect(save.started.every((at) => at < result.connectedAt)).toBe(true);
    expect(save.record).toMatchObject({
      saved: false,
      attempts: save.started.length,
      status: 1,
      signal: null,
      ms: 10_000,
      failure: "gateway-owns-state",
      leadMs: 10_000,
    });
    expect(save.record.tries.every(({ endedAt }) => endedAt !== null)).toBe(true);
  });

  it("stops as the fixture's failure when the save succeeds only after Connected", async () => {
    // The state is free only after the app has seen Connected; a look still on its way lands then.
    const save = restart({ lead: 3000, gap: [6500, 60_000], connected: 6000 });
    const result = await save.settle();
    expect(result).toMatchObject({ stop: "account-saved-after-reconnect" });
    expect(result.savedAt!).toBeGreaterThan(result.connectedAt);
    expect(save.started.every((at) => at < result.connectedAt)).toBe(true);
  });

  it("starts no attempt once the reconnect wait gives up", async () => {
    const t0 = Date.now();
    let gaveUpAt = 0;
    const save = restart({
      lead: 3000,
      gap: [0, 0],
      connected: 0,
      waitForReturn: async () => {
        await wait(5000);
        gaveUpAt = Date.now() - t0;
        throw new Error("Connected was not seen after Reconnecting.");
      },
    });
    await expect(save.settle()).rejects.toThrow("Connected was not seen");
    expect(save.started.length).toBeGreaterThan(2);
    for (const at of save.started) expect(at).toBeLessThan(gaveUpAt);
  });

  it("counts an attempt that could not run as other, and goes on", async () => {
    const record = emptySaveRecord();
    let calls = 0;
    const done = saveDuringRestart({
      attempt: async () => {
        calls += 1;
        await wait(1000);
        throw new Error("spawn failed");
      },
      applyConfig: () => undefined,
      waitForReturn: async () => {
        await wait(3000);
        return Date.now();
      },
      now: () => Date.now(),
      record,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await done).toMatchObject({ stop: "account-save-failed" });
    expect(calls).toBeGreaterThan(1);
    expect(record).toMatchObject({ saved: false, failure: "other", attempts: calls });
  });

  it("records when the gateway's process went and when the next one came", async () => {
    const t0 = Date.now();
    const now = () => Date.now() - t0;
    // The old process until 3 s, none until 7 s, then a new one.
    const watch = watchGatewayProcess(async () => {
      const at = now();
      return at < 3000 ? 100 : at < 7000 ? null : 200;
    }, now);
    await vi.advanceTimersByTimeAsync(10_000);
    const watchStopped = watch.stop();
    await vi.advanceTimersByTimeAsync(250);
    await watchStopped;
    expect(watch.change(2000)).toEqual({ oldLastSeenAt: 750, newFirstSeenAt: 5000, samples: 41 });
    expect(watch.change(null)).toBeNull();
    const blind = watchGatewayProcess(async () => {
      throw new Error("launchctl is not there");
    }, now);
    await vi.advanceTimersByTimeAsync(2000);
    const blindStopped = blind.stop();
    await vi.advanceTimersByTimeAsync(250);
    await blindStopped;
    expect(blind.change(0)).toBeNull();
  });

  it("names why an attempt failed from how it ended and what it said", () => {
    const ended = { status: 1, timedOut: false, started: true, output: "" };
    expect(saveFailure({ ...ended, status: 0, output: REFUSAL })).toBeNull();
    expect(saveFailure({ ...ended, output: `[proxy] routing\n${REFUSAL}\n` })).toBe(
      "gateway-owns-state",
    );
    expect(
      saveFailure({
        ...ended,
        output:
          "Cannot admit models.authSetApiKey for system/agent credentials in state root /state: Gateway lock owner identity could not be verified. No local mutation was attempted.",
      }),
    ).toBe("owner-unavailable");
    expect(
      saveFailure({
        ...ended,
        output: "Failed to update auth profile store; the auth store lock may be busy.",
      }),
    ).toBe("store-busy");
    expect(saveFailure({ ...ended, status: null, timedOut: true, output: REFUSAL })).toBe(
      "timed-out",
    );
    expect(saveFailure({ ...ended, status: null, started: false })).toBe("not-started");
    expect(saveFailure({ ...ended, output: seeded("Something else") })).toBe("other");
  });

  it("publishes the save's numbers and fixed ids, at most 24 attempts, and refuses its own words", () => {
    const raw = rawResult();
    const tries = Array.from({ length: 30 }, (_, index) => ({
      startedAt: index * 1000 - 4000,
      endedAt: index * 1000 - 1000,
      failure: "gateway-owns-state",
    }));
    raw.accountSave = {
      saved: false,
      attempts: 30,
      totalMs: 33_000,
      status: 1,
      signal: null,
      ms: 3000,
      failure: "gateway-owns-state",
      leadMs: 3100,
      tries,
      gatewayProcess: { oldLastSeenAt: 2250, newFirstSeenAt: 9750, samples: 120 },
    };
    const result = assertPublic(publicResult(raw));
    expect(result.accountSave!.tries).toEqual(tries.slice(0, 24));
    expect(result.accountSave).toMatchObject({
      attempts: 30,
      leadMs: 3100,
      gatewayProcess: { oldLastSeenAt: 2250, newFirstSeenAt: 9750, samples: 120 },
    });
    raw.accountSave = {
      ...raw.accountSave,
      status: null,
      signal: "SIGKILL",
      failure: "timed-out",
      tries: [{ startedAt: -3000, endedAt: null, failure: null }],
      gatewayProcess: null,
    };
    expect(assertPublic(publicResult(raw)).accountSave).toMatchObject({
      signal: "SIGKILL",
      failure: "timed-out",
      tries: [{ startedAt: -3000, endedAt: null, failure: null }],
      gatewayProcess: null,
    });
    // Free text never reaches the result: reasons and signals fall back to "other".
    raw.accountSave = {
      ...raw.accountSave,
      failure: REFUSAL,
      signal: seeded("SIG"),
      status: TOKEN as never,
      tries: [{ startedAt: TOKEN as never, endedAt: 1, failure: seeded("refused") }],
      gatewayProcess: { oldLastSeenAt: EMAIL as never, newFirstSeenAt: 1, samples: TOKEN as never },
    };
    const text = JSON.stringify(assertPublic(publicResult(raw)));
    expect(text).not.toContain("profile-id");
    for (const value of SEEDED) expect(text).not.toContain(value);
    expect(publicResult(raw).accountSave).toMatchObject({
      failure: "other",
      signal: "other",
      status: null,
      tries: [{ startedAt: null, endedAt: 1, failure: "other" }],
      gatewayProcess: { oldLastSeenAt: null, newFirstSeenAt: 1, samples: 0 },
    });
    // And the check's own last guard refuses it if it got there anyway.
    const checked = publicResult(rawResult());
    const save = checked.accountSave!;
    for (const failure of [REFUSAL, seeded("refused")]) {
      expect(() => assertPublic({ ...checked, accountSave: { ...save, failure } })).toThrow(
        /unlisted value at result\.accountSave\.failure/,
      );
      expect(() =>
        assertPublic({
          ...checked,
          accountSave: { ...save, tries: [{ startedAt: 0, endedAt: 1, failure }] },
        }),
      ).toThrow(/unlisted value at result\.accountSave\.tries\[0\]\.failure/);
    }
    expect(() => assertPublic({ ...checked, accountSave: { ...save, signal: "SIGWHAT" } })).toThrow(
      /unlisted value at result\.accountSave\.signal/,
    );
    const long = Array.from({ length: 25 }, () => ({ startedAt: 0, endedAt: 1, failure: null }));
    expect(() => assertPublic({ ...checked, accountSave: { ...save, tries: long } })).toThrow(
      /too long a list at result\.accountSave\.tries/,
    );
  });
});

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
