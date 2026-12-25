// The status strip's state and words (docs/design/visual-language.md, section 11),
// derived from state the shell already has.

import {
  LIVE_UPDATES_NOT_STARTED,
  type BridgeCommand,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import { gatewayTitle, machineName } from "../../../../packages/ui/src/format.ts";
import {
  awayMachine,
  seenWords,
  WORKS_ON_WORDS,
} from "../../../../packages/ui/src/bots/works-on-words.ts";
import { detailText } from "../../../../packages/ui/src/strip-detail.ts";
import { SIZE_TOKENS as S } from "../theme/tokens.ts";
import { CONVERSATION_WORDS } from "./conversation-words.ts";
import { restartingOn } from "./engine-update.ts";
import { stripState } from "./gateway-state.ts";

/**
 * Where the shell is after a connection problem: "dropped" from the moment the
 * connection is not connected until the gateway's bots and tasks (and the open
 * task) have loaded again.
 */
export type SyncPhase = "none" | "dropped";

/**
 * Whether the chat itself says the open task failed and offers its Try again: always without a
 * drop, and after one when bots and tasks failed too, since the strip then says that instead
 * (#592). Otherwise the strip says it, with the one Try again: never both.
 */
export function failureInChat(state: ClawtrateState, phase: SyncPhase): boolean {
  return phase !== "dropped" || state.discovery.status === "error";
}

/** The chat notes, above what it shows of the open task, that the task failed to reload. */
export function refreshNoteShown(
  state: ClawtrateState,
  phase: SyncPhase,
  transcript: Transcript | undefined,
): boolean {
  return failureInChat(state, phase) && transcript?.status === "error";
}

/** The note's words: what failed, the task's live updates or its reload. */
export function refreshNoteWords(transcript: Transcript | undefined): string {
  return transcript?.error === LIVE_UPDATES_NOT_STARTED
    ? LIVE_UPDATES_NOT_STARTED
    : CONVERSATION_WORDS.refreshFailed;
}

/**
 * Try again for the open task: the request core offers the desktop. It reads the task again,
 * subscribing again if it failed, and only while it still failed with the error shown, so a
 * second press before the retry is seen reads nothing more.
 */
export function reloadCommand(
  key: string,
  transcript: Transcript | undefined,
): Extract<BridgeCommand, { type: "reloadSession" }> {
  return transcript?.status === "error" && transcript.error !== null
    ? { type: "reloadSession", key, failed: transcript.error }
    : { type: "reloadSession", key };
}

/**
 * The open task's history has loaded since the latest connect. A transcript
 * kept from before the drop still says "ready", so its load time decides.
 */
export function taskInSync(state: ClawtrateState, taskKey: string | null): boolean {
  if (!taskKey) return true;
  const transcript = state.transcripts[taskKey];
  return (
    transcript?.status === "ready" &&
    (transcript.loadedAt ?? 0) >= (state.connection.connectedAt ?? 0)
  );
}

type TaskSync = {
  target: ClawtrateState["connection"]["target"];
  connectedAt: number | null;
  dropped: ReadonlySet<string>;
};

/** The tasks still catching up, including any chat covered by another screen. */
export function taskSyncAfter(previous: TaskSync | null, state: ClawtrateState): TaskSync {
  const { target, connectedAt, status } = state.connection;
  const sameTarget = previous?.target === target;
  const before = sameTarget ? previous : null;
  const dropped =
    status !== "connected" || (before?.connectedAt != null && before.connectedAt !== connectedAt)
      ? Object.keys(state.transcripts)
      : [...(before?.dropped ?? [])];
  const pending = dropped.filter(
    (key) =>
      state.transcripts[key] !== undefined &&
      (status !== "connected" || state.discovery.status !== "ready" || !taskInSync(state, key)),
  );
  if (
    before &&
    connectedAt === before.connectedAt &&
    pending.length === before.dropped.size &&
    pending.every((key) => before.dropped.has(key))
  )
    return before;
  return { target, connectedAt, dropped: new Set(pending) };
}

export type Strip = {
  tone: "warn" | "danger" | "off";
  /** The state. It keeps its place beside the action and shortens only after the explanation. */
  text: string;
  /** The state in fewer words, for the one-pane layout. */
  short?: string;
  /** The explanation after the middle dot; it shortens first. */
  more: string | null;
  /**
   * The failure's own words, behind the strip's "Details" disclosure: never the headline. When
   * they are the explanation itself, as "Can't reach…"'s error is, the disclosure is offered only
   * while the strip leaves the explanation out.
   */
  detail?: string | null;
  action: "retry" | "reload" | "reconnect" | null;
  /** Show the host's retry countdown in the text. */
  countdown: boolean;
};

/**
 * The one strip for the conversation, from state the shell already has. The
 * footer's dot and words and the composer read the same connection state, so
 * the three always agree.
 */
export function stripFor(
  state: ClawtrateState,
  phase: SyncPhase,
  taskKey: string | null,
  /** On the engine, its machine's name (`phoneMachine`), told before any welcome. */
  on?: string,
): Strip | null {
  const { connection, discovery } = state;
  const transcript = taskKey ? state.transcripts[taskKey] : undefined;
  // The engine's own update restarts it: the drop is expected, so nothing to retry.
  if (connection.status !== "connected" && state.engineUpdate?.phase === "restarting")
    return {
      tone: "off",
      text: restartingOn(on ?? machineName(connection)),
      more: null,
      action: null,
      countdown: false,
    };
  switch (stripState(connection)) {
    case "connecting":
      return {
        tone: "warn",
        text: connection.gatewayName ? `Reconnecting to ${connection.gatewayName}` : "Reconnecting",
        more: "showing saved messages",
        action: "retry",
        countdown: true,
      };
    case "offline":
      return {
        tone: "danger",
        text: `Can't reach ${on ?? gatewayTitle(connection)}`,
        ...(!connection.gatewayName && on === undefined && { short: "Can't reach the gateway" }),
        more: connection.error?.message ?? "showing saved messages",
        detail: connection.error?.message ?? null,
        action: "retry",
        countdown: false,
      };
    case "disconnected":
      return {
        tone: "off",
        text: connection.gatewayName
          ? `Disconnected from ${connection.gatewayName}`
          : "Disconnected",
        more: "showing saved messages",
        action: "reconnect",
        countdown: false,
      };
    case "connected":
      break;
    default:
      return null;
  }
  if (discovery.status === "error") {
    return {
      tone: "danger",
      text: "Couldn't load bots and tasks",
      short: "Couldn't load bots",
      more: discovery.error,
      detail: discovery.detail,
      action: "retry",
      countdown: false,
    };
  }
  if (phase === "dropped" && transcript?.status === "error") {
    return {
      tone: "danger",
      text: "Couldn't sync this task",
      more: transcript.error === LIVE_UPDATES_NOT_STARTED ? LIVE_UPDATES_NOT_STARTED : null,
      action: "reload",
      countdown: false,
    };
  }
  // On the engine, the open task's bot works on a machine that isn't connected: nothing to press.
  const botId = Object.keys(state.tasksByBot).find((id) =>
    state.tasksByBot[id]!.some((task) => task.key === taskKey),
  );
  const away = awayMachine(state.workMachines, state.bots.find((bot) => bot.id === botId)?.worksOn);
  if (away)
    return {
      tone: "off",
      text: WORKS_ON_WORDS.notConnected(away.name),
      more: WORKS_ON_WORDS.seen(seenWords(away.lastSeenAt)),
      action: null,
      countdown: false,
    };
  return null;
}

/** The strip's words for its state, with the host's retry countdown when it shows one. */
export function stripText(strip: Strip, seconds: number | null): string {
  if (!strip.countdown) return strip.text;
  return seconds ? `${strip.text} in ${seconds}s` : `${strip.text}…`;
}

/**
 * The failure's message as the disclosure shows it, or null when there is none to show: every
 * credential this host holds scrubbed out of the whole message first, so a bound can't cut one
 * in two and leave part of it, then the desktop's rules (`detailText`).
 */
export function stripDetail(strip: Strip, redact: (text: string) => string): string | null {
  return strip.detail ? detailText(redact(strip.detail)) || null : null;
}

/** The disclosure's name, for its button and its panel, as on Usage's limits error. */
export const STRIP_DETAIL_LABEL = "Details";

/** The strip's height at the usual text size (visual-language.md, section 11), in points. */
export const STRIP_HEIGHT = 34;
/** The strip's buttons are 26 points tall; each one's touch reaches 44 (`tap-min`). */
export const STRIP_BUTTON_HEIGHT = 26;
export const ACTION_SLOP = (S["tap-min"] - STRIP_BUTTON_HEIGHT) / 2;
/** The disclosure is its chevron alone, as on the desktop's phone layout. */
export const DETAIL_TOGGLE = { width: 28, height: STRIP_BUTTON_HEIGHT };
export const DETAIL_TOGGLE_SLOP = {
  top: ACTION_SLOP,
  bottom: ACTION_SLOP,
  left: (S["tap-min"] - DETAIL_TOGGLE.width) / 2,
  right: (S["tap-min"] - DETAIL_TOGGLE.width) / 2,
};
/** Room after the chevron so its touch and the action's don't overlap. */
export const DETAIL_TOGGLE_CLEAR = DETAIL_TOGGLE_SLOP.right + ACTION_SLOP - S["space-2"];
/** The open message's most, as a share of the window's height; longer, it scrolls within. */
export const DETAIL_MAX_SHARE = 0.4;

/** The strip's action, in words. */
export const STRIP_ACTION_WORDS: Record<NonNullable<Strip["action"]>, string> = {
  retry: "Retry now",
  reconnect: "Reconnect",
  reload: "Try again",
};
