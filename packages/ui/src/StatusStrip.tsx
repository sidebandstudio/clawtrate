import { LIVE_UPDATES_NOT_STARTED, type ClawtrateState, type Transcript } from "@clawtrate/core";
import { useEffect, useId, useState } from "react";
import { ordinaryUpdate, updatingHere, updatingStripWords } from "./bots/update-words.ts";
import { gatewayTitle, machineName } from "./format.ts";
import { ChevronIcon } from "./icons.tsx";
import { taskInSync, type SyncPhase } from "./live-flags.ts";
import { OTHER_WORDS } from "./OtherComputer.tsx";
import { detailText } from "./strip-detail.ts";

export { DETAIL_SHOWN_CHARS, detailText } from "./strip-detail.ts";
export { liveFlags, taskInSync, type SyncPhase } from "./live-flags.ts";

export const SYNCED_FOR_MS = 4000;

/** The open task failed to reload but still shows what was loaded before. */
export function refreshFailed(transcript: Transcript | undefined): boolean {
  return transcript?.status === "error" && transcript.items.length > 0;
}

/**
 * The conversation notes that the open task failed to reload: always without a drop, and after
 * one when bots and tasks failed too, since the strip then says that instead (#592).
 */
export function refreshNoteShown(
  state: ClawtrateState,
  phase: SyncPhase,
  transcript: Transcript | undefined,
): boolean {
  return (phase !== "dropped" || state.discovery.status === "error") && refreshFailed(transcript);
}

/** The note's words: what failed, the task's live updates or its reload. */
export function refreshNoteWords(transcript: Transcript | undefined): string {
  return transcript?.error === LIVE_UPDATES_NOT_STARTED
    ? LIVE_UPDATES_NOT_STARTED
    : "Couldn't refresh this conversation. Showing what was loaded before.";
}

export function useSyncPhase(state: ClawtrateState, taskKey: string | null): SyncPhase {
  const connected = state.connection.status === "connected";
  // The wait under a machine's kept view is no drop: its end says nothing, no "Synced".
  const kept = state.connection.saved !== undefined;
  const [phase, setPhase] = useState<SyncPhase>(connected || kept ? "none" : "dropped");
  // Adjusted while rendering, so the strip never shows a stale state for a frame.
  // "Synced" waits for bots, tasks and the open task's reload to succeed.
  if (!connected && !kept && phase !== "dropped") setPhase("dropped");
  else if (
    connected &&
    phase === "dropped" &&
    state.discovery.status === "ready" &&
    taskInSync(state, taskKey)
  ) {
    setPhase("synced");
  }
  useEffect(() => {
    if (phase !== "synced") return;
    const timer = setTimeout(() => setPhase("none"), SYNCED_FOR_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  return phase;
}

export type Strip = {
  /** `busy`: OpenClaw updating or restarting as it should, grey with its pulse. */
  tone: "warn" | "danger" | "ok" | "off" | "busy";
  /** The state. It keeps its place beside the action and shortens only after the explanation. */
  text: string;
  /** The state in fewer words, for the one-pane layout. */
  short?: string;
  /** The explanation after the middle dot; it shortens first. */
  more: string | null;
  /**
   * The gateway's own words for the failure, behind the strip's "Gateway's message" disclosure:
   * never the headline, and reachable by keyboard, touch and screen reader.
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
): Strip | null {
  const { connection, discovery } = state;
  const transcript = taskKey ? state.transcripts[taskKey] : undefined;
  switch (connection.status) {
    case "reconnecting":
    case "connecting": {
      // OpenClaw updating on this gateway, as the update engine knows it (#590), or restarting,
      // as the gateway said (#913).
      const updating = updatingHere(state);
      if (updating) {
        const words = updatingStripWords(updating);
        return {
          tone:
            updating.stage === "away" || updating.stage === "not-back"
              ? "danger"
              : ordinaryUpdate(updating)
                ? "busy"
                : "warn",
          text: words.text,
          short: words.short,
          more: words.more ?? "showing saved messages",
          action: words.retry ? "retry" : null,
          countdown: false,
        };
      }
      return {
        tone: "warn",
        text: "Reconnecting",
        more: "showing saved messages",
        action: "retry",
        countdown: true,
      };
    }
    case "error":
      if (connection.wait?.stopped && connection.otherComputer?.current) {
        const name = connection.otherComputer.name;
        return {
          tone: "danger",
          text: OTHER_WORDS.failed(name),
          short: OTHER_WORDS.failed(name),
          more: OTHER_WORDS.removeAndAddAgain,
          action: null,
          countdown: false,
        };
      }
      return {
        tone: "danger",
        text: `Can't reach ${gatewayTitle(connection)}`,
        short: connection.engine
          ? `Can't reach ${machineName(connection)}`
          : "Can't reach the gateway",
        more: connection.error?.message ?? "showing saved messages",
        action: "retry",
        countdown: false,
      };
    case "disconnected":
      return {
        tone: "off",
        text: "Disconnected",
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
  if (phase === "dropped") {
    if (transcript?.status === "error") {
      return {
        tone: "danger",
        text: "Couldn't sync this task",
        // Its history loaded, but nothing live reaches it: that is the news (#592).
        more: transcript.error === LIVE_UPDATES_NOT_STARTED ? LIVE_UPDATES_NOT_STARTED : null,
        action: "reload",
        countdown: false,
      };
    }
    // Back, but bots, tasks or the open task have not loaded again yet.
    return { tone: "warn", text: "Connected", more: "catching up", action: null, countdown: false };
  }
  if (phase === "synced") {
    return { tone: "ok", text: "Synced", more: null, action: null, countdown: false };
  }
  return null;
}

/**
 * One compact pill in the protected band under the title pill, centred on the
 * conversation. It overlays the transcript, so nothing moves when it comes or
 * goes, and it mounts only when needed, so its countdown starts then.
 */
export function StatusStrip({
  strip,
  retryAt,
  onRetry,
  onReload,
  detailOpen = false,
}: {
  strip: Strip;
  retryAt: number | null;
  onRetry: () => void;
  onReload: () => void;
  /** Whether the gateway's message starts open. */
  detailOpen?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(detailOpen);
  const detailId = useId();
  const detail = strip.detail ? detailText(strip.detail) : null;
  useEffect(() => {
    if (!strip.countdown) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [strip.countdown]);
  const seconds =
    strip.countdown && retryAt !== null ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : null;
  const text = strip.countdown
    ? seconds
      ? `Reconnecting in ${seconds}s`
      : "Reconnecting…"
    : strip.text;
  return (
    <>
      <div
        className="status-strip"
        role="status"
        data-tone={strip.tone}
        data-testid="status-strip"
        title={strip.more ? `${text} · ${strip.more}` : text}
      >
        <span className="status-dot" aria-hidden="true" />
        <span className="status-strip-text">
          {strip.short ? (
            <strong>
              <span className="strip-long">{text}</span>
              <span className="strip-short">{strip.short}</span>
            </strong>
          ) : (
            <strong>{text}</strong>
          )}
          {strip.more && <span>· {strip.more}</span>}
        </span>
        {/* On a phone the button is its chevron alone, so the strip stays one line and its
            state stays whole; its name is the same everywhere. */}
        {detail && (
          <button
            type="button"
            className="button strip-detail-toggle"
            aria-label="Gateway's message"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen((was) => !was)}
          >
            <span className="strip-long">Gateway's message</span>
            <ChevronIcon className="strip-short" />
          </button>
        )}
        {strip.action && (
          <button
            type="button"
            className="button"
            onClick={strip.action === "reload" ? onReload : onRetry}
          >
            {strip.action === "retry"
              ? "Retry now"
              : strip.action === "reconnect"
                ? "Reconnect"
                : "Try again"}
          </button>
        )}
      </div>
      {/* Outside the live region: opened on request, never announced by itself. */}
      {detail && open && (
        <div
          id={detailId}
          className="status-strip-detail"
          role="region"
          aria-label="Gateway's message"
          data-testid="status-strip-detail"
        >
          <p>{detail}</p>
        </div>
      )}
    </>
  );
}
