// A bot on the person's Claude plan, through the Claude Code program on the Mac that runs their
// gateway (#1657). OpenClaw runs a bot through Claude Code when the bot's model is an Anthropic
// model whose runtime is `claude-cli`; Claude Code then answers on whatever it is signed in to.
// Clawtrate never signs in, and never reads, keeps or passes on a sign-in: it learns whether
// Claude Code is signed in only by asking the program itself (`claude auth status --json`, on the
// host), and keeps of the answer only its status, its kind and a short plan name. What crosses
// the bridge is `ClaudeCodeCheck` and `ClaudeCodeChange`, plain data with no credential in it.
//
// Here: reading the program's two answers, choosing the model, and the one write that points one
// bot at Claude Code and its Undo. Whether the bot then answers is the person's to see, in its own
// conversation, where any failure shows as every failure does.

import { type MissingStep } from "./accounts.ts";
import { asRecord } from "./mapping.ts";
/** The plan names the program is known to report; any other is kept as no name. */
export const CLAUDE_PLANS = ["pro", "max", "team", "enterprise"] as const;
export type ClaudePlanName = (typeof CLAUDE_PLANS)[number];

/**
 * What the host found of Claude Code on the gateway's Mac. `plan`: signed in to a Claude plan;
 * `other`: signed in some other way (an API key, a cloud provider), which isn't the plan;
 * `signed-out`; `not-found`: no program at the places it is installed; `unknown`: it didn't
 * answer in time, or its answer didn't read. `elsewhere` (F-681): the desktop host, connected to a
 * gateway it hasn't proved is on this Mac (or with no way to prove it: Windows, a development
 * build): it can't check Claude Code there, and a bot may still be moved onto it unchecked.
 * `unavailable`: no desktop host (the phone, the web), or a page or a connection that changed.
 */
export type ClaudeCodeStatus =
  | "plan"
  | "other"
  | "signed-out"
  | "not-found"
  | "unknown"
  | "elsewhere"
  | "unavailable";

/**
 * What a press of the plan's card showed (F-681): the card's mode, checked on this Mac (`local`)
 * or not (`elsewhere`), and the connection that showed it, by its hello (`ConnectionState.hello`,
 * which every connect raises, a reconnect to the same gateway included). The host writes only
 * while both are still so.
 */
export type ClaudeCodeShown = { mode: "local" | "elsewhere"; hello: number };

export type ClaudeCodeCheck = {
  status: ClaudeCodeStatus;
  /** The program's version, `x.y.z`, when it said one. */
  version: string | null;
  /** The plan's short name as the program gives it, one of `CLAUDE_PLANS`, with `plan` only. */
  plan: ClaudePlanName | null;
  /**
   * The mode and the connection this answer was given on (F-681): what a press of the card it
   * draws carries back. Absent with `unavailable`.
   */
  shown?: ClaudeCodeShown;
};

/** A press's `ClaudeCodeShown` as it crosses the bridge, or null when it isn't one. */
export function shownOf(value: unknown): ClaudeCodeShown | null {
  const raw = asRecord(value);
  if (raw?.mode !== "local" && raw?.mode !== "elsewhere") return null;
  if (typeof raw.hello !== "number" || !Number.isSafeInteger(raw.hello) || raw.hello < 0)
    return null;
  return { mode: raw.mode, hello: raw.hello };
}

/**
 * The host's move of one bot onto Claude Code, as it keeps it: its own id, which Undo names;
 * whether the gateway applied it (`yes`), took it without applying it yet (`no`), or took it and
 * couldn't be read back (`unknown`); and the plan the host's check found right before it.
 */
export type ClaudeCodeMove = {
  id: string;
  botId: string;
  applied: "yes" | "no" | "unknown";
  plan: ClaudePlanName | null;
  /** Made where the host checked Claude Code on this Mac; false where it couldn't check (F-681). */
  onThisMac: boolean;
};

/**
 * A bot made on the plan (first-bot setup, New bot): the bot, what of its making did not land, and
 * the move onto Claude Code, made only once the bot was made whole (null otherwise), or why a bot
 * made whole wasn't moved after all (the plan gone, the page or the gateway left).
 */
export type ClaudeCodeMade = {
  botId: string;
  missing: MissingStep[];
  move: ClaudeCodeMove | null;
  notMoved: string | null;
};

/**
 * Why an install the app saw end left no Claude Code, as far as the app can know it, shown in plain
 * words, only when it says more than "didn't finish installing": its own download of the
 * installer failed (`network`); there was no room for it on this Mac (`room`); the system refused
 * to start it (`refused`). An installer that ran and ended with an error has no cause.
 */
export type ClaudeCodeSetUpCause = {
  kind: "network" | "room" | "refused";
};

/**
 * What the card shows of Set up, from the desktop host (#1657). `none`: nothing going or left, and
 * `available` says whether Set up may be offered here at all (where the host can look, with its
 * lock usable). `installing`: under way, here or in another copy of the app, or started and not
 * seen to end, for ten minutes from its start. `unfinished`: not seen found at the end; `retry`
 * only when this run of the app saw the installer end normally, with its `cause` when it said one.
 */
export type ClaudeCodeSetUpState =
  | { phase: "none"; available: boolean }
  | { phase: "installing" }
  | { phase: "unfinished"; retry: boolean; cause: ClaudeCodeSetUpCause | null };

export type ClaudeCodeSignInEnd = {
  ended: "found" | "changed" | "unfinished" | "cancelled" | "stopped" | "not-started";
};

/** Undo's answer: put back as before (read back so), and which settings were changed since. */
export type ClaudeCodeUndo = {
  restored: boolean;
  kept: Array<"model" | "runtime">;
  /** After it, the bot still runs through Claude Code, by the config as it resolves. */
  throughProgram: boolean;
};
