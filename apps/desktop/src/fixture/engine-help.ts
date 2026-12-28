// Get help on the engine (#1649) in the fixture: a made-up engine's answer to `help.check`, put in
// words by the engine client's own `engineHelpChecks`, for the person the fixture's connection is.
// Asked about a bot, its Claude Code is signed out and the run failed for it; asked about none,
// Claude Code is ready and Codex isn't installed. `enginehelp=<state>` in the address answers with
// one other state instead (`ENGINE_HELP_STATES`). Every name here is made up.
import {
  chatsOwnModel,
  type ClawtrateState,
  type HelpCheck,
  type HelpState,
  type HelpSubject,
} from "@clawtrate/core";
import type { HelpAnswer } from "@clawtrate/engine/wire";
// Only Get help's words: the client's whole index would load the engine's wire, which needs
// Intl.Segmenter as it loads, and some scenes take that away.
import {
  engineCheck,
  engineHelpChecks,
  helpViewer,
  olderEngineCheck,
} from "@clawtrate/engine-client/help";

export const ENGINE_HELP_STATES = [
  "missing",
  "limit",
  "gone",
  "moved",
  "folder",
  "model",
  "away",
  "two-computers",
  "there-signed-out",
  "elsewhere",
  "space",
  "well",
  "failed",
  "free-models",
  "unknown",
  "two",
  "older",
  "offline",
] as const;
type EngineHelpState = (typeof ENGINE_HELP_STATES)[number];

const stateOf = (): EngineHelpState | null => {
  const asked = new URLSearchParams(globalThis.location?.search ?? "").get("enginehelp");
  return ENGINE_HELP_STATES.find((each) => each === asked) ?? null;
};

const CLAUDE = {
  agent: "claude",
  version: "2.1.9 (Claude Code)",
  signInCommand: "claude",
} as const;
const SUBSCRIPTION = { id: "claude", name: "Claude Code", homeChanged: false, out: null };
const LAPTOP = "Spare laptop";
const MISSING_FOLDER = "/Volumes/Work/Clawtrate/bots/otto";

/** The answer about a bot for `state`: its program and subscription as that state has them. */
function botAnswer(subject: HelpSubject, state: EngineHelpState | null): HelpAnswer {
  const ready = { ...CLAUDE, state: "ready" as const };
  const there = { agent: "claude" as const, state: "unknown" as const, signInCommand: null };
  const bot = { id: subject.botId, folderMissing: false, subscription: SUBSCRIPTION };
  const turn = subject.run && {
    turn: {
      id: subject.run.runId,
      status: "failed" as const,
      failureKind: "not-signed-in" as const,
      resetsAt: null,
      elsewhere: false,
    },
  };
  switch (state) {
    case "missing":
      return {
        agents: [{ agent: "claude", state: "not-found", signInCommand: "claude" }],
        bot,
        lowOnSpace: false,
      };
    case "limit":
      return {
        agents: [ready],
        bot: { ...bot, subscription: { ...SUBSCRIPTION, out: { until: null } } },
        lowOnSpace: false,
      };
    case "gone":
      return { agents: [ready], bot: { ...bot, subscription: null }, lowOnSpace: false };
    case "moved":
      return {
        agents: [ready],
        bot: { ...bot, subscription: { ...SUBSCRIPTION, homeChanged: true } },
        lowOnSpace: false,
      };
    case "folder":
      return { agents: [ready], bot: { ...bot, folderMissing: true }, lowOnSpace: false };
    case "model":
      return {
        agents: [ready],
        bot,
        lowOnSpace: false,
        ...(turn && { turn: { ...turn.turn, failureKind: "model-refused" as const } }),
      };
    case "away":
    case "two-computers":
      return {
        agents: [there],
        bot: { ...bot, elsewhere: true, computer: { name: LAPTOP, connected: false } },
        lowOnSpace: false,
      };
    case "there-signed-out":
      return {
        agents: [there],
        bot: {
          ...bot,
          elsewhere: true,
          computer: { name: LAPTOP, connected: true, program: "not-signed-in" },
        },
        lowOnSpace: false,
      };
    case "elsewhere":
      return { agents: [there], bot: { ...bot, elsewhere: true }, lowOnSpace: false };
    case "space":
      return { agents: [ready], bot, lowOnSpace: true };
    case "well":
      return { agents: [ready], bot, lowOnSpace: false };
    case "failed":
    case "free-models": {
      const kind: "usage-limit" | "other" = state === "free-models" ? "usage-limit" : "other";
      return {
        agents: [ready],
        bot,
        lowOnSpace: false,
        ...(turn && { turn: { ...turn.turn, failureKind: kind } }),
      };
    }
    case "unknown":
      return { agents: [{ ...CLAUDE, state: "unknown" }], bot, lowOnSpace: false };
    case "two":
      return {
        agents: [{ ...CLAUDE, state: "not-signed-in" }],
        bot: { ...bot, subscription: { ...SUBSCRIPTION, out: { until: null } } },
        lowOnSpace: true,
        ...turn,
      };
    default:
      return { agents: [{ ...CLAUDE, state: "not-signed-in" }], bot, ...turn };
  }
}

export function engineHelp(
  state: ClawtrateState,
  subject: HelpSubject | null,
  now: number,
): HelpState {
  const asked = stateOf();
  const viewer = helpViewer(state.connection);
  const bot = state.bots.find((each) => each.id === subject?.botId);
  const checks: HelpCheck[] =
    asked === "older"
      ? [olderEngineCheck(viewer.computer)]
      : // As the client: no read goes out while the engine isn't connected.
        asked === "offline" || state.connection.status !== "connected"
        ? [engineCheck("not-connected")]
        : engineHelpChecks(
            subject === null
              ? {
                  agents: [
                    { ...CLAUDE, state: "ready" },
                    { agent: "codex", state: "not-found", signInCommand: "codex login" },
                  ],
                }
              : botAnswer(subject, asked),
            viewer,
            bot && (asked === "folder" ? { ...bot, missingFolder: MISSING_FOLDER } : bot),
            {
              chatsModel: chatsOwnModel(state, subject?.botId, subject?.run?.key),
              twoConnected: asked === "two-computers",
            },
          );
  return {
    status: "ready",
    origin: { gatewayId: null, target: state.connection.target },
    checks,
    repair: null,
    checkedAt: now,
    subject,
    attempts: [],
  };
}
