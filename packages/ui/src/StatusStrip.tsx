import {
  LIVE_UPDATES_NOT_STARTED,
  longRestartLine,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ordinaryUpdate, updatingHere, updatingStripWords } from "./bots/update-words.ts";
import { computerTitle, otherInside } from "./computer-title.ts";
import { machineName } from "./format.ts";
import { ChevronIcon } from "./icons.tsx";
import { taskInSync, type SyncPhase } from "./live-flags.ts";
import {
  diskFullTitle,
  lineText,
  OTHER_WORDS,
  LocalNetworkButton,
  unreachedWords,
  waitLine,
  type WaitStage,
} from "./OtherComputer.tsx";
import { detailText } from "./strip-detail.ts";
import { restartingSaid } from "./engine-update.ts";
import { OpenLoginItems, type StartHere } from "./BackgroundEngine.tsx";
import {
  BACKGROUND_WORDS,
  backgroundRestarting,
  backgroundStopped,
  onBackground,
} from "./background-engine.ts";

export { DETAIL_SHOWN_CHARS, detailText } from "./strip-detail.ts";
export { liveFlags, taskInSync, type SyncPhase } from "./live-flags.ts";

export const SYNCED_FOR_MS = 4000;
/** How long the bot of a wait that ended takes to fade from the strip. */
const SCENE_LEAVES_MS = 200;
/** What `--strip-band` holds beside the strip's own height: 42px for one of 34px. */
const BAND_BESIDE_PX = 8;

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

/** The strip's explanation while what is on screen loads again after a reconnect. */
export const CATCHING_UP = "catching up";

export type Strip = {
  /** `busy`: what goes on by itself and needs nothing from the person, grey with its pulse. */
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
  /**
   * `tryAgain`: the host stopped trying, and a press starts it again; `restart`: this computer's
   * own engine stopped responding, and a press starts it again at once; `computer`: what to do is on
   * the page of the computer in use, which a press opens; `start`: this Mac's background bots
   * stopped, and a press starts them (`StartHere`).
   */
  action: "retry" | "reload" | "reconnect" | "tryAgain" | "restart" | "computer" | "start" | null;
  /** Show the host's retry countdown in the text. */
  countdown: boolean;
  /** The wait for the engine: its bot at work beside the line, in place of the dot. */
  scene?: true;
  /** Beside its action, a button opens System Settings (`LocalNetworkButton`). */
  settings?: true;
  /** The whole line shows, on as many rows as it needs, and the band grows with it. */
  whole?: true;
};

/** What a chat shows while it can't be read again. Over anything else it is left out. */
export const SHOWING_SAVED = "showing saved messages";

/** An engine that restarts on its own update: nothing to press, and more to say once it is `long`. */
const restartStrip = (text: string, long: boolean): Strip => ({
  tone: "busy",
  text,
  more: long ? longRestartLine() : null,
  action: null,
  countdown: false,
  scene: true,
  ...(long && { whole: true as const }),
});

/**
 * The strip while the engine is known to restart on its update, or null: this Mac's background
 * bots, whoever began it and however long it takes, or any engine whose update this window follows.
 * The line at the message box asks the same (`awayReason`).
 */
export function engineRestart(
  { connection, engineUpdate }: Pick<ClawtrateState, "connection" | "engineUpdate">,
  stage: WaitStage | null,
): Strip | null {
  if (!connection.engine || unreachedWords(connection)) return null;
  if (backgroundRestarting(connection))
    return restartStrip(
      BACKGROUND_WORDS.restarting,
      connection.backgroundEngine?.update?.long === true,
    );
  if (backgroundStopped(connection) || engineUpdate?.phase !== "restarting") return null;
  const tries = connection.status === "connecting" || connection.status === "reconnecting";
  if (!tries || stage === null || stage === "unreached" || stage === "stopped") return null;
  return restartStrip(restartingSaid(connection), engineUpdate.long === true);
}

/**
 * The one strip for the conversation, from state the shell already has. The
 * footer's dot and words and the composer read the same connection state, so
 * the three always agree.
 */
export function stripFor(
  state: ClawtrateState,
  phase: SyncPhase,
  taskKey: string | null,
  /** On the engine, the wait's stage (`useWait`). */
  stage: WaitStage | null = null,
): Strip | null {
  const { connection, discovery } = state;
  const transcript = taskKey ? state.transcripts[taskKey] : undefined;
  // The view kept of a machine says it syncs in the rail once it is connected, with no warning
  // over it; while it is away, the wait is said over it as over any chat.
  if (connection.saved && connection.status === "connected") return null;
  const { otherComputer } = connection;
  const other = otherComputer?.current ? otherInside(otherComputer, connection.computer) : null;
  // Another machine the host stopped trying: what stopped it, and the one thing that fixes it.
  const unreached = connection.engine ? unreachedWords(connection) : null;
  if (unreached?.key || unreached?.code || unreached?.checkSsh || unreached?.byCode)
    return {
      tone: "danger",
      text: unreached.title.replace(/\.$/, ""),
      more: null,
      action: "computer",
      countdown: false,
    };
  if (unreached)
    return {
      tone: "danger",
      text: unreached.title.replace(/\.$/, ""),
      more: lineText(unreached.line),
      action: "tryAgain",
      countdown: false,
      // What to check on the local network is more than one row.
      ...(otherComputer?.lan && { whole: true as const }),
      ...(unreached.settings && { settings: true as const }),
    };
  // Nothing to press: the client tries again every second until the engine is back.
  const restart = engineRestart(state, stage);
  if (restart) return restart;
  // This Mac's background bots, the app on them: their engine stopped.
  if (backgroundStopped(connection))
    return {
      tone: "danger",
      text: BACKGROUND_WORDS.stopped,
      more: null,
      action: connection.backgroundEngine?.launcher ? "start" : "tryAgain",
      countdown: false,
    };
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
          more: words.more ?? SHOWING_SAVED,
          action: words.retry ? "retry" : null,
          countdown: false,
        };
      }
      // A full disk keeps this computer's own engine closed.
      if (connection.diskFull)
        return {
          tone: "danger",
          text: diskFullTitle(state.botHomes),
          more: OTHER_WORDS.diskFullLine,
          action: "tryAgain",
          countdown: false,
          whole: true,
        };
      // This computer's own engine, away past the host's limit while its host keeps starting it:
      // it stopped responding, and the one fix there is, a restart now.
      if (
        connection.engine &&
        stage === "unreached" &&
        connection.wait === undefined &&
        !onBackground(connection)
      )
        return {
          tone: "danger",
          text: OTHER_WORDS.engineStopped,
          short: OTHER_WORDS.engineStoppedShort,
          more: null,
          action: "restart",
          countdown: false,
        };
      // On the engine, one calm wait through every try: its bot at work, no countdown, and
      // Retry now as before.
      if (connection.engine && stage !== null && stage !== "unreached" && stage !== "stopped") {
        return {
          tone: "busy",
          text: waitLine(stage, machineName(connection)),
          more: null,
          action: "retry",
          countdown: false,
          scene: true,
        };
      }
      return {
        tone: "busy",
        text: "Reconnecting",
        more: SHOWING_SAVED,
        action: "retry",
        countdown: true,
      };
    }
    case "error":
      // Another computer that ended its session: the window's card says so, and no retry can work.
      if (connection.otherComputer?.current && connection.error?.code === "DEVICE_SESSION_ENDED")
        return null;
      if (connection.wait?.stopped && other) {
        return {
          tone: "danger",
          text: OTHER_WORDS.failed(other.name),
          short: OTHER_WORDS.failed(other.name),
          more: OTHER_WORDS.removeAndAddAgain,
          action: null,
          countdown: false,
        };
      }
      return {
        tone: "danger",
        text: `Can't reach ${other?.name ?? computerTitle(connection)}`,
        short: connection.engine
          ? `Can't reach ${machineName(connection)}`
          : "Can't reach the gateway",
        more: connection.error?.message ?? SHOWING_SAVED,
        action: "retry",
        countdown: false,
      };
    case "disconnected":
      return {
        tone: "off",
        text: "Disconnected",
        more: SHOWING_SAVED,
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
    return { tone: "busy", text: "Connected", more: CATCHING_UP, action: null, countdown: false };
  }
  if (phase === "synced") {
    return { tone: "ok", text: "Synced", more: null, action: null, countdown: false };
  }
  return null;
}

/**
 * One compact pill in the protected band under the title pill, centred on the
 * conversation. It overlays the transcript, so nothing moves when it comes or
 * goes, and it mounts only when needed, so its countdown starts then. A `whole`
 * one of more than one row makes the band as much taller.
 */
export function StatusStrip({
  strip,
  retryAt,
  onRetry,
  onReload,
  onOpenComputer,
  start,
  detailOpen = false,
  figure = null,
}: {
  strip: Strip;
  retryAt: number | null;
  onRetry: () => void;
  onReload: () => void;
  /** Opens the page of the computer in use (`computer`). */
  onOpenComputer?: (() => void) | undefined;
  /** This Mac's background bots' Start (`start`). */
  start?: StartHere | undefined;
  /** Whether the gateway's message starts open. */
  detailOpen?: boolean;
  /** For a wait (`scene`): the bot at work, in place of the dot. */
  figure?: ReactNode;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(detailOpen);
  // A wait that ended: its bot fades where it stood, then the dot is back.
  const scene = strip.scene === true && figure !== null;
  const [wasScene, setWasScene] = useState(scene);
  const [leaving, setLeaving] = useState<ReactNode>(null);
  if (scene !== wasScene) {
    setWasScene(scene);
    setLeaving(scene ? null : figure);
  }
  useEffect(() => {
    if (leaving === null) return;
    const timer = setTimeout(() => setLeaving(null), SCENE_LEAVES_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const pill = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = pill.current;
    const conversation = element?.closest<HTMLElement>(".conversation");
    if (!strip.whole || !element || !conversation) return;
    const fit = () =>
      conversation.style.setProperty("--strip-band", `${element.offsetHeight + BAND_BESIDE_PX}px`);
    fit();
    const size = new ResizeObserver(fit);
    size.observe(element, { box: "border-box" });
    return () => {
      size.disconnect();
      conversation.style.removeProperty("--strip-band");
    };
  }, [strip.whole]);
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
  const starts = strip.action === "start" ? start : undefined;
  return (
    <>
      <div
        ref={pill}
        className="status-strip"
        role="status"
        data-tone={strip.tone}
        data-testid="status-strip"
        {...(scene ? { "data-scene": "" } : {})}
        {...(strip.whole ? { "data-whole": "" } : {})}
        {...(strip.settings ? { "data-settings": "" } : {})}
        title={strip.more ? `${text} · ${strip.more}` : text}
      >
        {scene ? (
          figure
        ) : leaving !== null ? (
          <span className="wait-leaving">{leaving}</span>
        ) : (
          <span className="status-dot" aria-hidden="true" />
        )}
        <span className="status-strip-text">
          {strip.short ? (
            <strong>
              <span className="strip-long">{text}</span>
              <span className="strip-short">{strip.short}</span>
            </strong>
          ) : (
            <strong {...(scene ? { className: "wait-line" } : {})}>{text}</strong>
          )}
          {strip.more && (
            <span>
              <span className="strip-between">· </span>
              {strip.more}
            </span>
          )}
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
        {strip.settings && <LocalNetworkButton />}
        {strip.action && (
          <button
            type="button"
            className="button"
            aria-disabled={starts?.running || undefined}
            onClick={
              starts
                ? starts.press
                : strip.action === "reload"
                  ? onReload
                  : strip.action === "computer"
                    ? onOpenComputer
                    : onRetry
            }
          >
            {starts && !starts.failed
              ? starts.running
                ? BACKGROUND_WORDS.startingNow
                : BACKGROUND_WORDS.start
              : strip.action === "retry"
                ? "Retry now"
                : strip.action === "reconnect"
                  ? "Reconnect"
                  : strip.action === "restart"
                    ? OTHER_WORDS.restartEngine
                    : strip.action === "computer"
                      ? OTHER_WORDS.openMachineSettings
                      : OTHER_WORDS.tryAgain}
          </button>
        )}
      </div>
      {/* Why Start didn't go through: whole, where the strip's own line would cut it. */}
      {starts?.failed && (
        <div className="status-strip-detail" data-testid="status-strip-failed">
          <p role="alert">{starts.failed.words}</p>
          {starts.failed.loginItems && <OpenLoginItems />}
        </div>
      )}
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
