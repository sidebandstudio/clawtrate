// The uploaded result.json is public. It is built here only from fixed ids, numbers, booleans
// and a few strictly shaped values, so no text the app shows, no log line and no path reaches
// it. `assertPublic` checks the finished object again before it is written.
import { readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND_FAILURES, COMMANDS } from "./command-failure.ts";
import { isSettingsReadLine, settingsReadCounts, settingsReadLog } from "./settings-read-log.ts";
import { PICTURE_SCREENS, REQUIRED_SCOPES, WITHHELD } from "./screens.ts";
import { FORBIDDEN_KINDS, STEPS, verdict, type StepStatus } from "./verdict.ts";

/** The read whose second try failed, when the check lost its view of the app. */
export const LOST_READS = ["window-read", "conversation-read"] as const;

/** The message the check types. The public trace names it only as "first-message". */
export const FIRST_MESSAGE = "Hello from the packaged first-run check.";

/** Why a step passed or stopped. */
export const OUTCOMES = [
  "clean",
  "not-found-automatic",
  "not-found-after-this-computer",
  "installed",
  "picker-opened-automatically",
  "scripted-account-saved",
  "replied",
  "developer-tools-present",
  "openclaw-profile-present",
  "openclaw-on-path",
  "openclaw-service-present",
  "app-did-not-start",
  "app-stopped",
  "lost-view-of-app",
  "action-failed",
  "screen-did-not-appear",
  "forbidden-screen",
  "system-observation-failed",
  "setup-could-not-tell",
  "gateway-keeps-account",
  "account-check-failed",
  "offers-try-again",
  "advanced-control-count",
  "no-install-button",
  "no-app-data",
  "fixture-failed",
  "account-save-failed",
  "reconnect-not-observed",
  "account-saved-after-reconnect",
  "sheet-gateway-unavailable",
  "sheet-still-open",
  "sheet-closed-without-first-bot",
  "probe-no-scripted-response",
  "create-pressed-more-than-once",
  "transcript-not-found",
  "scopes-missing",
  "version-not-shown",
  "version-mismatch",
  "unexpected-error",
] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** What the check was waiting for when a screen did not appear. */
export const WAITS = [
  "not-found-or-location",
  "not-found-card",
  "install-confirmation",
  "install-progress",
  "install-end",
  "account-picker",
  "untouched-account-picker",
  "first-bot-form",
  "account-check-or-conversation",
  "new-conversation",
  "scripted-reply",
  "gateway-settings",
  "granted-scopes",
  "conversation-after-inspection",
] as const;
export type Wait = (typeof WAITS)[number];

/** Headings and notices the walk can meet, by id. Anything else is "unlisted". */
const SCREENS: readonly [string, RegExp][] = [
  ["app-name", /^Clawtrate$/],
  ["where-openclaw-runs", /^Where does OpenClaw run\?$/],
  ["openclaw-not-found", /^Clawtrate didn't find OpenClaw here$/],
  ["install-confirmation", /^Set up OpenClaw on this computer\?$/i],
  ["setting-up-openclaw", /^Setting up OpenClaw/i],
  ["openclaw-running", /^OpenClaw is running$/],
  ["connecting-to-openclaw", /^Connecting to OpenClaw/i],
  ["setup-could-not-tell", /^Clawtrate couldn't tell what is on this computer$/],
  ["could-not-run-openclaw", /^Clawtrate couldn't run OpenClaw here$/],
  ["openclaw-too-old", /^This OpenClaw is too old for automatic setup$/],
  ["another-sign-in", /^This gateway uses another way to sign in$/],
  ["changed-since-you-looked", /^This changed since you looked/i],
  ["connect-an-account", /^Connect an account$/],
  ["no-accounts-yet", /^No accounts yet$/],
  ["make-your-first-bot", /^Make your first bot$/],
  ["set-up-your-first-bot", /^Set up your first bot$/],
  ["waiting-for-reconnect", /^Waiting for your gateway to reconnect/i],
  ["gateway-not-reconnected", /^Your gateway hasn.t reconnected/i],
  ["checking-account", /^Checking this account/i],
  ["checking-models", /^Checking which models your gateway can use/i],
  ["no-tasks-yet", /^No tasks yet/i],
  ["send-a-message", /^Send a message to start/i],
  ["settings", /^Settings$/],
];
export const SCREEN_IDS = [...SCREENS.map(([id]) => id), "unlisted"];

/** A heading's id, or "unlisted". */
export function headingId(text: string): string {
  return SCREENS.find(([, pattern]) => pattern.test(text))?.[0] ?? "unlisted";
}

/** The controls the check presses, by id. */
const PRESSES: readonly [string, RegExp][] = [
  ["this-computer", /^This computer\b/],
  ["set-up-openclaw-here", /^Set up OpenClaw here$/],
  ["confirm-install", /^Set up OpenClaw$/i],
  ["create-first-bot", /^(?:Create bot|(?:Make|Create|Start) (?:your )?first bot)[.…]?$/i],
  ["return", /^Return$/],
  ["settings", /^Settings$/],
  ["gateway", /^Gateway$/],
  ["close-settings", /^Close settings$/],
];
export const FIXTURE_NOTES = [
  "provider-started",
  "config-written",
  "account-saved",
  "account-save-exited",
  "label-reader-failed-once",
  "frame-capture-failed-once",
] as const;
export type FixtureNote = (typeof FIXTURE_NOTES)[number];

/** Why an attempt of the fixture's account save failed (`account-save.ts`). */
export const SAVE_FAILURES = [
  "gateway-owns-state",
  "owner-unavailable",
  "lock-timed-out",
  "state-in-maintenance",
  "store-busy",
  "timed-out",
  "not-started",
  "other",
] as const;
export type SaveFailure = (typeof SAVE_FAILURES)[number];
/** How an attempt ended: its exit code, a signal, the fixture's limit, or no start. */
const SAVE_EXITS = ["code", "signal", "limit", "not-started"] as const;
/** The signals an attempt is named by. Any other is "other". */
const SAVE_SIGNALS = ["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP", "SIGABRT", "SIGSEGV"] as const;
/** The public result lists this many attempts at most (`SAVE_ATTEMPTS`). */
const LISTED_SAVE_ATTEMPTS = 2;

/** Which part of a system sample failed (`system-observation.ts`). */
export const SAMPLE_FAILURES = [
  "windows-timed-out",
  "windows-failed",
  "windows-unparsed",
  "processes-timed-out",
  "processes-failed",
] as const;
export type SampleFailureId = (typeof SAMPLE_FAILURES)[number];

const SCREENSHOTS = /^0[1-6]-[a-z]+(?:-[a-z]+)*\.png$/;
const VERSION = /^\d{4}\.\d{1,2}\.\d{1,2}$/;
const RELEASE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const COMMIT = /^[0-9a-f]{40}$/;
const PERMISSION_OWNERS = [
  "UserNotificationCenter",
  "CoreServicesUIAgent",
  "Local Network Privacy",
  "Install Command Line Developer Tools",
];

/** What the driver holds at the end of a walk. Free text in it is dropped, never copied. */
export type RawStep = {
  step: string;
  status: StepStatus;
  seconds: number;
  outcome: string | null;
  waitingFor?: string | null;
  lastHeading?: string | null;
  count?: number | null;
  forbidden?: string | null;
  /** For `unexpected-error`: which of the check's own commands failed, and how. */
  failedCommand?: { command: string; how: string; status: number | null } | null;
  /** For `system-observation-failed`: which part of the sample failed. */
  observationFailure?: string | null;
  /** The error's own message. It stays on the runner. */
  message?: string | null;
  screenshot: string | null;
};
/** Each capture: published only when `withheld` is null. */
export type RawPicture = { file: string; screen: string | null; withheld: string | null };
export type RawResult = {
  mode: "pull-request" | "push" | "release";
  testedCommit: string | null;
  pullRequestHead: string | null;
  releaseVersion: string | null;
  steps: RawStep[];
  pictures: RawPicture[];
  journey: {
    installFinishedAt: number | null;
    workspaceAt: number | null;
    replyAt: number | null;
    changedSinceLookAt: number | null;
    cards: { step: string; seconds: number; headings: string[] }[];
  };
  gatewayVersion: { reported: string | null; expected: string | null };
  scopes: { inspected: boolean; seen: string[] };
  appOutput: string | null;
  accountSheet: {
    outcome: string;
    observedReconnect: boolean;
    secondsSinceAccountSaved: number;
    secondsAvailable: number;
  } | null;
  accountProbe: { checkingScreenObserved: boolean; scriptedResponses: number } | null;
  /** The fixture's account save (`account-save.ts`): each attempt, and the gateway's process. */
  accountSave: {
    saved: boolean;
    attempts: {
      startedAt: number;
      endedAt: number;
      exit: string;
      status: number | null;
      signal: string | null;
      failure: string | null;
    }[];
    gatewayProcess: {
      oldLastSeenAt: number | null;
      newFirstSeenAt: number | null;
      samples: number;
    } | null;
  } | null;
  /** Failed system samples taken again, and how many of those then worked. */
  observation: { retries: number; recovered: number };
  accountTiming: Record<string, number | boolean | null>;
  pressCounts: Record<string, number>;
  accessibility: { rereads: number; recovered: number; lostRead?: string | null };
  trace: {
    kind: string;
    text: string;
    purpose?: string;
    performed?: boolean;
    /** On `account-save-exited`: how that attempt ended. */
    saveExit?: {
      exit: string;
      status: number | null;
      signal: string | null;
      failure: string | null;
    };
    seconds: number;
    step: string;
  }[];
  diagnostics: {
    activeDeveloperDirectory: boolean;
    gitIsAppleStub: boolean;
    otherGits: number;
    stubCalled: string;
    dialogShown: string;
    installerProcessObserved: boolean;
    permissionWindowOwners: string[];
    notFoundAdvancedCount: number | null;
    afterConnectionSeconds: number | null;
    homeMode: string | null;
    homeOwnedByAppUser: boolean;
    homeIsDirectory: boolean;
    localGatewayHelper: string;
  };
};

const pick = <T extends string, F extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: F,
): T | F => (allowed.includes(value as T) ? (value as T) : fallback);
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const shaped = (value: unknown, pattern: RegExp) =>
  typeof value === "string" && pattern.test(value) ? value : null;
const since = (from: number | null, to: number | null) =>
  from !== null && to !== null && to >= from ? Math.round((to - from) * 10) / 10 : null;

const FAILURES = ["app-stopped", "lost-view-of-app", "step-failed"] as const;

const failedCommand = (found: { command: unknown; how: unknown; status: unknown }) => ({
  command: pick(found.command, COMMANDS, "other"),
  how: pick(found.how, COMMAND_FAILURES, "other"),
  status: number(found.status),
});
const saveExit = (found: {
  exit: unknown;
  status: unknown;
  signal: unknown;
  failure: unknown;
}) => ({
  exit: pick(found.exit, SAVE_EXITS, "unlisted"),
  status: number(found.status),
  signal: found.signal == null ? null : pick(found.signal, SAVE_SIGNALS, "other"),
  failure: found.failure == null ? null : pick(found.failure, SAVE_FAILURES, "other"),
});

export function publicResult(raw: RawResult) {
  const pictures = raw.pictures.flatMap(({ file, screen, withheld }) =>
    SCREENSHOTS.test(file)
      ? [
          {
            file,
            screen: screen === null ? null : pick(screen, PICTURE_SCREENS, "unlisted"),
            withheld: withheld === null ? null : pick(withheld, WITHHELD, "unlisted"),
          },
        ]
      : [],
  );
  const published = new Set(pictures.flatMap(({ file, withheld }) => (withheld ? [] : [file])));
  const steps = STEPS.map((step, index) => {
    const found = raw.steps[index];
    const status = found?.step === step ? found.status : "not-reached";
    return {
      step,
      status: pick(status, ["passed", "failed", "not-reached"] as const, "not-reached"),
      seconds: number(found?.seconds) ?? 0,
      outcome: found?.outcome == null ? null : pick(found.outcome, OUTCOMES, "unexpected-error"),
      waitingFor: found?.waitingFor == null ? null : pick(found.waitingFor, WAITS, "unlisted"),
      lastScreen: found?.lastHeading == null ? null : headingId(found.lastHeading),
      count: number(found?.count),
      forbidden:
        found?.forbidden == null ? null : pick(found.forbidden, FORBIDDEN_KINDS, "unlisted"),
      failedCommand: found?.failedCommand == null ? null : failedCommand(found.failedCommand),
      observationFailure:
        found?.observationFailure == null
          ? null
          : pick(found.observationFailure, SAMPLE_FAILURES, "unlisted"),
      screenshot: published.has(found?.screenshot ?? "") ? found!.screenshot : null,
    };
  });
  const stopped = steps.find(({ status }) => status === "failed");
  const failure = !stopped
    ? null
    : stopped.outcome === "app-stopped" || stopped.outcome === "app-did-not-start"
      ? "app-stopped"
      : stopped.outcome === "lost-view-of-app"
        ? "lost-view-of-app"
        : "step-failed";

  const reported = shaped(raw.gatewayVersion.reported, VERSION);
  const expected = shaped(raw.gatewayVersion.expected, VERSION);
  const seen = new Set(raw.scopes.seen);
  const granted = REQUIRED_SCOPES.filter((scope) => seen.has(scope));
  const scopes = {
    status: !raw.scopes.inspected
      ? "not-checked"
      : granted.length === REQUIRED_SCOPES.length
        ? "verified"
        : "missing",
    granted,
  };
  const lines = raw.appOutput === null ? [] : settingsReadLog(raw.appOutput);
  const counts = settingsReadCounts(lines);
  const { journey } = raw;
  const screens: { step: string; seconds: number; screens: string[] }[] = [];
  for (const card of journey.cards) {
    const ids = [...new Set(card.headings.map(headingId))];
    if (ids.join() === screens.at(-1)?.screens.join()) continue;
    screens.push({
      step: pick(card.step, STEPS, STEPS[0]),
      seconds: number(card.seconds) ?? 0,
      screens: ids,
    });
  }
  const d = raw.diagnostics;
  const passed = verdict(steps) === "passed" && scopes.status === "verified" && reported !== null;
  return {
    verdict: passed && (expected === null || reported === expected) ? "passed" : "failed",
    failure,
    tested: {
      mode: pick(raw.mode, ["pull-request", "push", "release"] as const, "pull-request"),
      commit: shaped(raw.testedCommit, COMMIT),
      pullRequestHead: shaped(raw.pullRequestHead, COMMIT),
      releaseVersion: shaped(raw.releaseVersion, RELEASE),
    },
    steps,
    pictures,
    timings: {
      installFinishedAt: number(journey.installFinishedAt),
      workspaceAt: number(journey.workspaceAt),
      replyAt: number(journey.replyAt),
      installEndToWorkspace: since(journey.installFinishedAt, journey.workspaceAt),
      workspaceToReply: since(journey.workspaceAt, journey.replyAt),
      changedSinceYouLookedAt: number(journey.changedSinceLookAt),
    },
    screensBetweenConnectAndReply: screens,
    gatewayVersion: {
      reported,
      expected,
      matches: expected === null || reported === null ? null : reported === expected,
    },
    scopes,
    settingsReads: {
      lines,
      ...counts,
      recoveredAfterReadingAgain: counts.readingAgain > 0 && counts.answered > 0,
    },
    accountSheet: raw.accountSheet && {
      outcome: pick(
        raw.accountSheet.outcome,
        ["advanced-without-press", "closed-without-press", "still-open", "gateway-unavailable"],
        "unlisted",
      ),
      observedReconnect: raw.accountSheet.observedReconnect === true,
      secondsSinceAccountSaved: number(raw.accountSheet.secondsSinceAccountSaved),
      secondsAvailable: number(raw.accountSheet.secondsAvailable),
    },
    accountProbe: raw.accountProbe && {
      checkingScreenObserved: raw.accountProbe.checkingScreenObserved === true,
      scriptedResponses: number(raw.accountProbe.scriptedResponses),
    },
    accountSave: raw.accountSave && {
      saved: raw.accountSave.saved === true,
      attempts: raw.accountSave.attempts.slice(0, LISTED_SAVE_ATTEMPTS).map((attempt) => ({
        startedAt: number(attempt.startedAt),
        endedAt: number(attempt.endedAt),
        ...saveExit(attempt),
      })),
      gatewayProcess: raw.accountSave.gatewayProcess && {
        oldLastSeenAt: number(raw.accountSave.gatewayProcess.oldLastSeenAt),
        newFirstSeenAt: number(raw.accountSave.gatewayProcess.newFirstSeenAt),
        samples: number(raw.accountSave.gatewayProcess.samples) ?? 0,
      },
    },
    observation: {
      retries: number(raw.observation.retries) ?? 0,
      recovered: number(raw.observation.recovered) ?? 0,
    },
    accountTiming: Object.fromEntries(
      [
        "configAt",
        "savedAt",
        "sheetWaitingAt",
        "railReconnectingAt",
        "railConnectedAt",
        "sheetAdvancedAt",
        "savedBeforeConnected",
      ].map((key) => {
        const value = raw.accountTiming[key];
        return [key, typeof value === "boolean" ? value : number(value)];
      }),
    ),
    pressCounts: Object.fromEntries(
      ["person", "inspection", "fixture"].map((key) => [key, number(raw.pressCounts[key]) ?? 0]),
    ),
    accessibility: {
      rereads: number(raw.accessibility.rereads) ?? 0,
      recovered: number(raw.accessibility.recovered) ?? 0,
      lostRead: LOST_READS.find((id) => id === raw.accessibility.lostRead) ?? null,
    },
    trace: raw.trace.flatMap((entry) => {
      const base = { seconds: number(entry.seconds) ?? 0, step: pick(entry.step, STEPS, STEPS[0]) };
      if (entry.kind === "press") {
        return [
          {
            ...base,
            kind: "press",
            id: PRESSES.find(([, pattern]) => pattern.test(entry.text))?.[0] ?? "unlisted",
            purpose: pick(entry.purpose, ["person", "inspection", "fixture"], "unlisted"),
            performed: entry.performed === true,
          },
        ];
      }
      if (entry.kind === "fixture") {
        const id = pick(entry.text, FIXTURE_NOTES, "unlisted");
        return [
          {
            ...base,
            kind: "fixture",
            id,
            ...(id === "account-save-exited" && entry.saveExit ? saveExit(entry.saveExit) : {}),
          },
        ];
      }
      if (entry.kind === "type") {
        return [
          {
            ...base,
            kind: "type",
            id: entry.text === FIRST_MESSAGE ? "first-message" : "unlisted",
          },
        ];
      }
      // Screen entries are raw Accessibility text and stay out.
      return [];
    }),
    diagnostics: {
      activeDeveloperDirectory: d.activeDeveloperDirectory === true,
      gitIsAppleStub: d.gitIsAppleStub === true,
      otherGits: number(d.otherGits) ?? 0,
      stubCalled: pick(d.stubCalled, ["called", "not-called", "unverified"], "unverified"),
      dialogShown: pick(d.dialogShown, ["shown", "not-observed", "unverified"], "unverified"),
      installerProcessObserved: d.installerProcessObserved === true,
      permissionWindowOwners: [
        ...new Set(
          d.permissionWindowOwners.map((owner) => pick(owner, PERMISSION_OWNERS, "other")),
        ),
      ],
      notFoundAdvancedCount: number(d.notFoundAdvancedCount),
      afterConnectionSeconds: number(d.afterConnectionSeconds),
      homeMode: shaped(d.homeMode, /^[0-7]{3}$/),
      homeOwnedByAppUser: d.homeOwnedByAppUser === true,
      homeIsDirectory: d.homeIsDirectory === true,
      localGatewayHelper: pick(
        d.localGatewayHelper,
        ["added-by-check", "bundled", "missing"],
        "missing",
      ),
    },
  };
}

export type PublicResult = ReturnType<typeof publicResult>;

/** Strings allowed anywhere: every id above. Others must have the shape their key allows. */
const ANYWHERE = new Set<string>([
  ...OUTCOMES,
  ...WAITS,
  ...SCREEN_IDS,
  ...PRESSES.map(([id]) => id),
  ...FIXTURE_NOTES,
  ...SAVE_FAILURES,
  ...SAVE_EXITS,
  ...SAVE_SIGNALS,
  ...SAMPLE_FAILURES,
  ...COMMANDS,
  ...COMMAND_FAILURES,
  ...FORBIDDEN_KINDS,
  ...STEPS,
  ...FAILURES,
  ...REQUIRED_SCOPES,
  ...PICTURE_SCREENS,
  ...WITHHELD,
  ...PERMISSION_OWNERS,
  ...LOST_READS,
  "passed",
  "failed",
  "not-reached",
  "not-checked",
  "verified",
  "missing",
  "pull-request",
  "push",
  "release",
  "press",
  "fixture",
  "type",
  "person",
  "inspection",
  "first-message",
  "unlisted",
  "other",
  "called",
  "not-called",
  "unverified",
  "shown",
  "not-observed",
  "added-by-check",
  "bundled",
  "advanced-without-press",
  "closed-without-press",
  "still-open",
  "gateway-unavailable",
]);
const BY_KEY: Record<string, RegExp> = {
  commit: COMMIT,
  pullRequestHead: COMMIT,
  releaseVersion: RELEASE,
  reported: VERSION,
  expected: VERSION,
  screenshot: SCREENSHOTS,
  file: SCREENSHOTS,
  homeMode: /^[0-7]{3}$/,
};

/** The longest list each key may hold. */
const LIST_LIMITS: Record<string, number> = { attempts: LISTED_SAVE_ATTEMPTS };

/** Throws on any string in the result that is neither a known id nor shaped as its key allows. */
export function assertPublic<T>(result: T): T {
  const walk = (value: unknown, key: string, path: string) => {
    if (Array.isArray(value) && value.length > (LIST_LIMITS[key] ?? Infinity)) {
      throw new Error(`The public result has too long a list at ${path}.`);
    }
    if (typeof value === "string") {
      const ok =
        ANYWHERE.has(value) ||
        BY_KEY[key]?.test(value) ||
        (key === "lines" && isSettingsReadLine(value));
      if (!ok) throw new Error(`The public result has an unlisted value at ${path}.`);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, key, `${path}[${index}]`));
    } else if (value && typeof value === "object") {
      for (const [name, item] of Object.entries(value)) walk(item, name, `${path}.${name}`);
    } else if (value !== null && !["number", "boolean"].includes(typeof value)) {
      throw new Error(`The public result has a ${typeof value} at ${path}.`);
    }
  };
  walk(result, "", "result");
  return result;
}

/**
 * Publishes only that the result was withheld: a fixed result.json, an empty settings-read log
 * and no picture. Pictures already in the upload folder move to the runner-only folder.
 */
export function withholdResult(out: string, raw: string) {
  writeFileSync(
    join(out, "result.json"),
    JSON.stringify({ verdict: "failed", failure: "step-failed", withheld: true }, null, 2) + "\n",
  );
  writeFileSync(join(out, "settings-read.log"), "");
  for (const name of readdirSync(out)) {
    if (name.endsWith(".png")) renameSync(join(out, name), join(raw, name));
  }
}
