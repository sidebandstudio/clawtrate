// A call with the open task's bot, as this window shows it: the session behind the composer's
// Call (`call-session.ts`), the Calling card, the strip at the top of the chat while the call is
// on, the live transcript sheet over the lower chat, and the one line under the composer after
// it. The call belongs to the task: opening another task or bot, or closing the window, hangs up;
// a window hidden or behind another keeps it. Only the meter and the Clawling move, on transform
// alone, and they hold still under reduced motion.
import type { Bot, ConnectionState, ReadingContext, Transcript, TranscriptItem } from "@clawtrate/core";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Avatar } from "./Avatar.tsx";
import { useBridge } from "./bridge.tsx";
import { CallLines, CallRowContext, type CallRowScope } from "./CallRow.tsx";
import { CALL_OFF, createCallSession, METER_BARS, type CallView } from "./call-session.ts";
import { CALL_SCREEN_WORDS, CALL_WORDS, callOffer, callTime, type CallOffer } from "./calls.ts";
import { DictationNote } from "./Dictation.tsx";
import { CaptionsIcon, CloseIcon, HangUpIcon, MicIcon } from "./icons.tsx";
import { currentRun, statusLineFor } from "./live.ts";
import { stillMotion } from "./rail-motion.ts";

export type CallScope = {
  offer: Exclude<CallOffer, { shown: false }>;
  view: CallView;
  start(): void;
  mute(): void;
  unmute(): void;
  hangUp(): void;
  clearLine(): void;
  sheet: boolean;
  setSheet(open: boolean): void;
};

const CallContext = createContext<CallScope | null>(null);

/** This window's call in the open task, for the composer: null where Call isn't offered. */
export const useCall = () => useContext(CallContext);

type On = Exclude<CallView, { phase: "off" }>;

// The task this window has a call on, for what is drawn outside the conversation: the window's
// unread count and the host's notifications leave that task's replies out while it is on.
let callingTask: string | null = null;
const callingListeners = new Set<() => void>();
function setCallingTask(key: string | null) {
  if (callingTask === key) return;
  callingTask = key;
  for (const listener of callingListeners) listener();
}
/** The task this window has a call on, or null. */
export function useCallingTask(): string | null {
  return useSyncExternalStore(
    (listener) => {
      callingListeners.add(listener);
      return () => void callingListeners.delete(listener);
    },
    () => callingTask,
  );
}

/**
 * The call scope of one task: its session on the host's speech and voice, fed the task's record,
 * and the rows' view of it. Call is offered only where the host has both sources.
 */
export function CallProvider({
  taskKey,
  transcript,
  connection,
  interactive,
  announce,
  children,
}: {
  taskKey: string;
  transcript: Transcript | undefined;
  connection: ConnectionState;
  interactive: boolean;
  announce: (text: string) => void;
  children: ReactNode;
}) {
  const bridge = useBridge();
  const { speech, voice } = bridge;
  const invokeRef = useRef(bridge.invoke.bind(bridge));
  useLayoutEffect(() => {
    invokeRef.current = bridge.invoke.bind(bridge);
  });
  const [shown, setShown] = useState<{ owner: object | null; view: CallView }>({
    owner: null,
    view: CALL_OFF,
  });
  const session = useMemo(() => {
    if (!speech || !voice) return null;
    const owner = {};
    const made = createCallSession({
      key: taskKey,
      speech,
      voice,
      invoke: ((command: Parameters<typeof bridge.invoke>[0]) =>
        invokeRef.current(command)) as typeof bridge.invoke,
      onChange: (view) => setShown({ owner, view }),
    });
    return { owner, made };
    // The bridge's invoke is read through its ref; a session lives as long as its task and sources.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskKey, speech, voice]);
  // Leaving the task or the bot hangs up: the microphone is let go as the view goes.
  useEffect(() => () => session?.made.hangUp(), [session]);
  const view = session && shown.owner === session.owner ? shown.view : CALL_OFF;
  const on = view.phase !== "off";
  // Closing the window hangs up. A window hidden, minimized or behind another keeps the call.
  useEffect(() => {
    if (!on || !session) return;
    const closed = () => session.made.hangUp();
    window.addEventListener("pagehide", closed);
    return () => window.removeEventListener("pagehide", closed);
  }, [on, session]);
  // What is drawn outside the conversation leaves this task's replies out while the call is on.
  useEffect(() => {
    if (!on) return;
    setCallingTask(taskKey);
    return () => setCallingTask(null);
  }, [on, taskKey]);
  // The record speaks: the call's state, its stored replies, and whether its bot is working.
  const callId = view.phase === "off" ? null : view.callId;
  const working = !!currentRun(transcript);
  const held = callId === null ? undefined : transcript?.calls?.find((call) => call.id === callId);
  const online = connection.status === "connected";
  useEffect(() => {
    if (!session || callId === null || !transcript) return;
    // The connection gone, the engine ends the call once its device is away; the microphone goes
    // now, and nothing is written over a connection that isn't there.
    const call =
      held && !online && held.ended === null
        ? { ...held, ended: "disconnected" as const, endedAt: Date.now() }
        : held;
    session.made.sync({ call, replies: transcript.items, working });
  }, [session, callId, held, transcript, working, online]);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (!on) setSheet(false);
  }, [on]);
  // A call on in this task that this window didn't make is another window's.
  const elsewhere =
    !on && (transcript?.calls?.some((call) => call.ended === null) ?? false);
  const offer: CallOffer =
    speech && voice ? callOffer(connection, { interactive, elsewhere }) : { shown: false };
  // Call no longer offered here mid-call (the connection lost its leave to write): hang up.
  useEffect(() => {
    if (on && !offer.shown) session?.made.hangUp();
  }, [on, offer.shown, session]);
  const disabled = offer.shown && offer.disabled;
  const reason = offer.shown && offer.disabled ? offer.reason : null;
  const scope = useMemo<CallScope | null>(
    () =>
      offer.shown
        ? {
            offer,
            view,
            start: () => {
              if (!disabled || on) session?.made.start();
            },
            mute: () => session?.made.mute(),
            unmute: () => session?.made.unmute(),
            hangUp: () => session?.made.hangUp(),
            clearLine: () => session?.made.clearLine(),
            sheet,
            setSheet,
          }
        : null,
    // What the offer says, not the object made each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [offer.shown, disabled, reason, view, session, sheet, on],
  );
  const rows = useMemo<CallRowScope>(
    () => ({
      again: scope && !on ? { disabled, reason, start: scope.start } : null,
      liveId: callId,
      openSheet: () => setSheet(true),
      announce,
    }),
    [scope, on, disabled, reason, callId, announce],
  );
  return (
    <CallContext.Provider value={scope}>
      <CallRowContext.Provider value={rows}>{children}</CallRowContext.Provider>
    </CallContext.Provider>
  );
}

/** The time now, read every quarter second while `on`; null while off. */
function useNow(on: boolean): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!on) return;
    const read = () => setNow(Date.now());
    const timer = setInterval(read, 250);
    read();
    return () => clearInterval(timer);
  }, [on]);
  return on ? now : null;
}

/** Minutes and seconds since `since`, read on the quarter second. */
function Elapsed({ since }: { since: number | null }) {
  const now = useNow(since !== null);
  return <>{callTime(since === null || now === null ? 0 : now - since)}</>;
}

/** A bar of the meter with no voice: a dot. */
const REST = 0.12;

/** The meter's still level under reduced motion: a voice's shape, held. */
const STILL = Array.from(
  { length: METER_BARS },
  (_, index) => REST + 0.55 * Math.sin((Math.PI * (index + 1)) / (METER_BARS + 1)) ** 2,
);

function Meter({ levels, rest }: { levels: readonly number[]; rest: boolean }) {
  const still = stillMotion();
  const shown = rest
    ? Array<number>(METER_BARS).fill(REST)
    : still
      ? STILL
      : [
          ...Array<number>(METER_BARS - levels.length).fill(REST),
          ...levels.map((level) => Math.max(REST, level)),
        ];
  return (
    <span
      className="call-meter"
      aria-hidden="true"
      data-testid="call-meter"
      data-rest={rest || undefined}
      data-still={(still && !rest) || undefined}
    >
      {shown.map((level, index) => (
        <span key={index} style={{ transform: `scaleY(${level.toFixed(3)})` }} />
      ))}
    </span>
  );
}

/** The state word of a call that is on. */
function stateWord(view: On, bot: string): string {
  if (view.muted) return CALL_SCREEN_WORDS.muted;
  if (view.phase === "speaking") return CALL_SCREEN_WORDS.speaking;
  if (view.phase === "working") return CALL_SCREEN_WORDS.working(bot);
  return CALL_SCREEN_WORDS.listening;
}

/**
 * The call at the top of the chat, from Calling to the end: the Calling card first, then the strip
 * with the line that says who hears, and the live transcript sheet over the lower chat when it is
 * open. Drawn into the transcript's wrap, over the messages.
 */
export function CallLayer({
  bot,
  transcript,
  connection,
  interactive,
  reading,
  wrap,
}: {
  bot: Bot;
  transcript: Transcript | undefined;
  connection: ConnectionState;
  interactive: boolean;
  reading?: ReadingContext;
  wrap: HTMLElement | null;
}) {
  const call = useCall();
  if (!call || call.view.phase === "off" || !wrap) return null;
  const view = call.view;
  return createPortal(
    view.phase === "calling" ? (
      <CallingCard bot={bot} onHangUp={call.hangUp} />
    ) : (
      <>
        <CallStrip
          bot={bot}
          view={view}
          call={call}
          live={liveLine(transcript, connection, interactive, reading)}
        />
        {call.sheet && (
          <CallSheet
            bot={bot.name}
            view={view}
            said={transcript?.items.filter((item) => item.callId === view.callId) ?? []}
            onClose={() => call.setSheet(false)}
          />
        )}
      </>
    ),
    wrap,
  );
}

/** The chat's own live line while the bot works, as its status line says it. */
function liveLine(
  transcript: Transcript | undefined,
  connection: ConnectionState,
  interactive: boolean,
  reading: ReadingContext | undefined,
): string | null {
  const run = currentRun(transcript);
  if (!run || !transcript) return null;
  return statusLineFor(run, transcript, {
    connected: connection.status === "connected",
    engine: connection.engine === true,
    interactive,
    reading,
  }).phrase;
}

function CallingCard({ bot, onHangUp }: { bot: Bot; onHangUp: () => void }) {
  const hangUp = useRef<HTMLButtonElement>(null);
  useEffect(() => hangUp.current?.focus(), []);
  return (
    <div
      className="call-calling"
      role="dialog"
      aria-label={CALL_SCREEN_WORDS.strip(bot.name)}
      data-testid="call-calling"
    >
      <span className="call-calling-face">
        <Avatar bot={bot} />
      </span>
      <b className="call-calling-name">{bot.name}</b>
      <span className="call-calling-state" role="status">
        {CALL_SCREEN_WORDS.calling}
      </span>
      <button
        ref={hangUp}
        type="button"
        className="icon-button call-hang-up"
        aria-label={CALL_SCREEN_WORDS.hangUp}
        title={CALL_SCREEN_WORDS.hangUp}
        onClick={onHangUp}
      >
        <HangUpIcon />
      </button>
    </div>
  );
}

function CallStrip({
  bot,
  view,
  call,
  live,
}: {
  bot: Bot;
  view: On;
  call: CallScope;
  live: string | null;
}) {
  const word = stateWord(view, bot.name);
  const rest = view.muted
    ? view.phase !== "speaking"
    : view.phase === "working" || view.phase === "calling";
  // The Clawling leans with the bot's voice while it speaks, and holds still otherwise.
  const still = stillMotion();
  const voice = view.phase === "speaking" && !still ? (view.levels.at(-1) ?? 0) : 0;
  const strip = useRef<HTMLDivElement>(null);
  // Call pressed again during the call: the strip gives a small nudge, and Hang up takes focus.
  const [nudged, setNudged] = useState(0);
  useEffect(() => {
    if (view.nudge !== 0) setNudged(view.nudge);
  }, [view.nudge]);
  useEffect(() => {
    if (nudged !== 0) strip.current?.querySelector<HTMLButtonElement>(".call-hang-up")?.focus();
  }, [nudged]);
  return (
    <div className="call-top" data-testid="call-top">
      <div
        ref={strip}
        key={nudged}
        className="call-strip"
        role="group"
        aria-label={CALL_SCREEN_WORDS.strip(bot.name)}
        data-testid="call-strip"
        data-phase={view.phase}
        data-muted={view.muted || undefined}
        data-nudged={nudged > 0 || undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape" && call.sheet) {
            event.preventDefault();
            call.setSheet(false);
          }
        }}
      >
        <span
          className="call-face"
          data-testid="call-face"
          style={voice ? { transform: `scale(${(1 + voice * 0.08).toFixed(3)})` } : undefined}
        >
          <Avatar bot={bot} />
        </span>
        <span className="call-who">
          <bdi className="call-name">{bot.name}</bdi>
          <span className="call-state" data-testid="call-state">
            <span className="call-time" data-testid="call-time">
              <Elapsed since={view.since} />
            </span>
            <span aria-hidden="true"> · </span>
            <span className="call-word" data-tone={view.muted ? "muted" : view.phase}>
              {word}
            </span>
          </span>
        </span>
        <Meter levels={view.levels} rest={rest} />
        <span className="call-controls">
          <button
            type="button"
            className="icon-button"
            aria-label={CALL_SCREEN_WORDS.transcript}
            title={CALL_SCREEN_WORDS.transcript}
            aria-pressed={call.sheet}
            onClick={() => call.setSheet(!call.sheet)}
          >
            <CaptionsIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={CALL_SCREEN_WORDS.mute}
            title={view.muted ? CALL_SCREEN_WORDS.unmute : CALL_SCREEN_WORDS.mute}
            aria-pressed={view.muted}
            onClick={() => (view.muted ? call.unmute() : call.mute())}
          >
            <MicIcon />
            {view.muted && <span className="call-mute-slash" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="icon-button call-hang-up"
            aria-label={CALL_SCREEN_WORDS.hangUp}
            title={CALL_SCREEN_WORDS.hangUp}
            onClick={call.hangUp}
          >
            <HangUpIcon />
          </button>
        </span>
      </div>
      {view.phase === "working" && live && (
        <p className="call-live" data-testid="call-live">
          {live}
        </p>
      )}
      <p className="call-hears" data-testid="call-hears" data-muted={view.muted || undefined}>
        {view.muted ? (
          CALL_SCREEN_WORDS.mutedLine(bot.name)
        ) : (
          <>
            <span className="call-hears-dot" aria-hidden="true" />
            {CALL_SCREEN_WORDS.hears(bot.name)}
          </>
        )}
      </p>
    </div>
  );
}

function CallSheet({
  bot,
  view,
  said,
  onClose,
}: {
  bot: string;
  view: On;
  said: readonly TranscriptItem[];
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => close.current?.focus(), []);
  // The latest words stay in view as they come.
  useLayoutEffect(() => {
    const element = body.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [said.length, view.hearing]);
  return (
    <section
      className="call-sheet"
      aria-label={CALL_SCREEN_WORDS.liveTranscript}
      data-testid="call-sheet"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <header className="call-sheet-head">
        <span className="call-hears-dot" aria-hidden="true" />
        <b>{CALL_SCREEN_WORDS.liveTranscript}</b>
        <span className="call-time">
          <Elapsed since={view.since} />
        </span>
        <button
          ref={close}
          type="button"
          className="icon-button"
          aria-label={CALL_SCREEN_WORDS.close}
          title={CALL_SCREEN_WORDS.close}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div ref={body} className="call-sheet-body" aria-live="polite">
        <CallLines said={said} bot={bot} />
        {view.hearing && (
          <p className="call-line call-line-pending" data-testid="call-hearing">
            <span className="call-line-who">You</span>
            <span className="call-line-words">{view.hearing}</span>
          </p>
        )}
      </div>
      <p className="call-sheet-foot">{CALL_SCREEN_WORDS.sheetFoot}</p>
    </section>
  );
}

/** The one line under the composer after a call: ended, dropped, refused or stopped. */
export function CallNote() {
  const call = useCall();
  const bridge = useBridge();
  if (!call || call.view.phase !== "off" || !call.view.line) return null;
  const line = call.view.line;
  if (line.kind === "refused")
    return (
      <DictationNote line={line} openSettings={bridge.speech?.openSettings?.bind(bridge.speech)} />
    );
  return (
    <p className="dictation-line" role="status" data-testid="call-line">
      {line.kind === "ended"
        ? CALL_SCREEN_WORDS.ended
        : line.kind === "dropped"
          ? CALL_WORDS.dropped
          : CALL_SCREEN_WORDS.failed(line.message)}
    </p>
  );
}
