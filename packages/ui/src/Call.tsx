// A call with the open task's bot, as this window shows it: the session behind the composer's
// Call (`call-session.ts`), the Calling card, the strip at the top of the chat while the call is
// on, the live transcript sheet over the lower chat, and the one line under the composer after
// it. The call belongs to the task: opening another task or bot, or closing the window, hangs up;
// a window hidden or behind another keeps it. Only the meter and the Clawling move, on transform
// alone, and they hold still under reduced motion.
import type { Bot, ConnectionState, Transcript, TranscriptItem } from "@clawtrate/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Avatar } from "./Avatar.tsx";
import { useBridge } from "./bridge.tsx";
import { useClippedText } from "./clipped-text.ts";
import { CallLines, CallRowContext, type CallRowScope } from "./CallRow.tsx";
import { useOffered } from "./call-offered.ts";
import { CALL_OFF, createCallSession, METER_BARS, type CallView } from "./call-session.ts";
import {
  botAnswering,
  callWorking,
  cutReplies,
  liveReply,
  unfinishedReplies,
  requestOpen,
  CALL_SCREEN_WORDS,
  CALL_WORDS,
  callOffer,
  callTime,
  type CallOffer,
} from "./calls.ts";
import { ChangeLanguage, DictationNote } from "./Dictation.tsx";
import { CaptionsIcon, CloseIcon, HangUpIcon, MicIcon } from "./icons.tsx";
import { stillMotion } from "./rail-motion.ts";
import { voiceSettings } from "./voice-settings.ts";

export type CallScope = {
  offer: Exclude<CallOffer, { shown: false }>;
  on: boolean;
  start(): void;
  mute(): void;
  unmute(): void;
  stopReading(): void;
  hangUp(): void;
  clearLine(): void;
  setDictating(active: boolean): void;
  sheet: boolean;
  setSheet(open: boolean): void;
};

const CallContext = createContext<CallScope | null>(null);
// Only the call display needs each meter sample. Keep the composer and past rows
// subscribed to the controls, which stay the same while the voice plays.
const CallViewContext = createContext<CallView>(CALL_OFF);

/** This window's call in the open task, for the composer: null where Call isn't offered. */
export const useCall = () => useContext(CallContext);

/** What a call that just ended couldn't send, refused at the bot's weekly limit; else null. */
export function useCallUnsent() {
  const view = useContext(CallViewContext);
  return view.phase === "off" && view.line?.kind === "failed" ? (view.line.unsent ?? null) : null;
}

type On = Exclude<CallView, { phase: "off" }>;

/**
 * The call scope of one task: its session on the host's speech and voice, fed the task's record,
 * and the rows' view of it. Call is offered only where the host has both sources and offers it.
 */
export function CallProvider({
  taskKey,
  transcript,
  connection,
  interactive,
  blocked,
  onCalling,
  children,
}: {
  taskKey: string;
  transcript: Transcript | undefined;
  connection: ConnectionState;
  interactive: boolean;
  blocked: boolean;
  onCalling: ((task: string | null) => void) | undefined;
  children: ReactNode;
}) {
  const bridge = useBridge();
  const { callSpeech: speech, voice } = bridge;
  const offered = useOffered(speech);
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
      settings: () => voiceSettings(voice).forCall(),
      language: async () => {
        const read = await bridge.speech?.languages?.read().catch(() => null);
        return read ? (read.chosen ?? read.own) : null;
      },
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
  useLayoutEffect(() => {
    if (!on) return;
    onCalling?.(taskKey);
    return () => onCalling?.(null);
  }, [on, taskKey, onCalling]);
  // The record speaks: the call's state, its stored replies, and whether a run of the call goes.
  const callId = view.phase === "off" ? null : view.callId;
  const working = callId !== null && !!transcript && callWorking(transcript, callId);
  const asking = !!transcript && requestOpen(transcript);
  const held = callId === null ? undefined : transcript?.calls?.find((call) => call.id === callId);
  const online = connection.status === "connected";
  useEffect(() => {
    if (!session) return;
    const live = transcript && liveReply(transcript);
    if (!on) return transcript && session.made.settle({ replies: transcript.items, live });
    if (!online) return session.made.disconnected();
    if (transcript && callId !== null)
      session.made.sync({
        call: held,
        replies: transcript.items,
        live,
        cut: cutReplies(transcript),
        unfinished: unfinishedReplies(transcript),
        working,
        asking,
      });
  }, [session, on, callId, held, transcript, working, asking, online]);
  const [dictating, setDictating] = useState(false);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (!on) setSheet(false);
  }, [on]);
  // A call on in this task that this window didn't make is another window's.
  const elsewhere = !on && (transcript?.calls?.some((call) => call.ended === null) ?? false);
  const offer: CallOffer =
    speech && voice && offered
      ? callOffer(connection, { interactive, elsewhere })
      : { shown: false };
  // Call no longer offered here mid-call (the connection lost its leave to write): hang up.
  useEffect(() => {
    if (on && !offer.shown) session?.made.hangUp();
  }, [on, offer.shown, session]);
  const disabled = blocked || dictating || (offer.shown && offer.disabled);
  const reason = offer.shown && offer.disabled ? offer.reason : null;
  const scope = useMemo<CallScope | null>(
    () =>
      offer.shown
        ? {
            offer,
            on,
            start: () => {
              if (!disabled || on) session?.made.start();
            },
            mute: () => session?.made.mute(),
            unmute: () => session?.made.unmute(),
            stopReading: () => session?.made.stopSpeaking(),
            hangUp: () => session?.made.hangUp(),
            clearLine: () => session?.made.clearLine(),
            setDictating,
            sheet,
            setSheet,
          }
        : null,
    // What the offer says, not the object made each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [offer.shown, disabled, reason, session, sheet, on],
  );
  const rows = useMemo<CallRowScope>(
    () => ({
      again: scope && !on ? { disabled, reason, start: scope.start } : null,
      liveId: callId,
      openSheet: () => setSheet(true),
    }),
    [scope, on, disabled, reason, callId],
  );
  return (
    <CallContext.Provider value={scope}>
      <CallRowContext.Provider value={rows}>
        <CallViewContext.Provider value={view}>{children}</CallViewContext.Provider>
      </CallRowContext.Provider>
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

/** It is the person's turn, and the microphone isn't on yet. */
const turningOn = (view: On): boolean =>
  !view.ready && !view.muted && !view.asking && view.phase === "listening";

/** The state word of a call that is on. */
function stateWord(view: On, bot: string): string {
  if (view.muted) return CALL_SCREEN_WORDS.muted;
  if (view.phase === "speaking") return CALL_SCREEN_WORDS.speaking;
  if (view.asking) return CALL_SCREEN_WORDS.waiting;
  if (view.phase === "working") return CALL_SCREEN_WORDS.working(bot);
  return turningOn(view) ? CALL_SCREEN_WORDS.moment : CALL_SCREEN_WORDS.listening;
}

/**
 * The call at the top of the chat, from Calling to the end: the Calling card first, then the strip
 * with the line that says who hears, and the live transcript sheet over the lower chat when it is
 * open. Drawn into the transcript's wrap, over the messages.
 */
export function CallLayer({
  bot,
  transcript,
  wrap,
}: {
  bot: Bot;
  transcript: Transcript | undefined;
  wrap: HTMLElement | null;
}) {
  const call = useCall();
  const view = useContext(CallViewContext);
  if (!call || view.phase === "off" || !wrap) return null;
  const closeSheet = () => {
    call.setSheet(false);
    wrap.querySelector<HTMLButtonElement>(".call-controls [aria-pressed]")?.focus();
  };
  return createPortal(
    view.phase === "calling" ? (
      <CallingCard bot={bot} ready={view.ready} onHangUp={call.hangUp} />
    ) : (
      <>
        <CallStrip
          bot={bot}
          view={view}
          call={call}
          answering={botAnswering(
            view.phase,
            transcript?.runs ?? [],
            transcript ? requestOpen(transcript) : false,
          )}
        />
        {call.sheet && (
          <CallSheet
            bot={bot.name}
            view={view}
            said={transcript?.items.filter((item) => item.callId === view.callId) ?? []}
            onClose={closeSheet}
          />
        )}
      </>
    ),
    wrap,
  );
}

function CallingCard({ bot, ready, onHangUp }: { bot: Bot; ready: boolean; onHangUp: () => void }) {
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
      {/* Announced only once the microphone is on. */}
      <span className="call-calling-state" role="status">
        <span aria-hidden={!ready || undefined}>
          {ready ? CALL_SCREEN_WORDS.calling : CALL_SCREEN_WORDS.moment}
        </span>
      </span>
      {!ready && <span className="call-calling-line">{CALL_SCREEN_WORDS.turningOn}</span>}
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

// The name and the microphone line can both wrap. Follow their combined height without
// involving the chat in the meter's renders. The file reader has no transcript to fade.
function followCallHeight(stack: HTMLDivElement | null) {
  const wrap = stack?.parentElement;
  if (!stack || !wrap?.classList.contains("transcript-wrap")) return;
  const measure = () => {
    const height = `${stack.offsetHeight}px`;
    if (wrap.style.getPropertyValue("--call-height") !== height)
      wrap.style.setProperty("--call-height", height);
  };
  measure();
  const resize = new ResizeObserver(measure);
  resize.observe(stack, { box: "border-box" });
  return () => {
    resize.disconnect();
    wrap.style.removeProperty("--call-height");
  };
}

const MIC_NAME_LIMIT = 40;

/** Leave room for the end of the microphone sentence, keeping whole characters. */
function microphoneName(name: string) {
  if (name.length <= MIC_NAME_LIMIT) return name;
  const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let count = 0;
  for (const { index } of characters.segment(name)) {
    if (count === MIC_NAME_LIMIT) return `${name.slice(0, index).trimEnd()}…`;
    count++;
  }
  return name;
}

/** `answering`: the bot still answers, by its reading aloud and the task's record (`botAnswering`). */
function CallStrip({
  bot,
  view,
  call,
  answering,
}: {
  bot: Bot;
  view: On;
  call: CallScope;
  answering: boolean;
}) {
  const word = stateWord(view, bot.name);
  const micName = useMemo(() => microphoneName(bot.name), [bot.name]);
  const starting = turningOn(view);
  const hears = view.ready && !view.muted && !view.asking && view.phase === "listening";
  const micLine = (name: string) =>
    view.muted
      ? answering
        ? CALL_SCREEN_WORDS.mutedAnswering(name)
        : CALL_SCREEN_WORDS.mutedLine(name)
      : view.asking
        ? CALL_SCREEN_WORDS.onCard
        : starting
          ? CALL_SCREEN_WORDS.turningOn
          : hears
            ? CALL_SCREEN_WORDS.hears(name)
            : CALL_SCREEN_WORDS.answering(name);
  const [measureName, nameClipped] = useClippedText(bot.name);
  const visibleLine = micLine(micName);
  const [measureLine, lineClipped] = useClippedText(visibleLine);
  const fullLine = visibleLine === micLine(bot.name) ? undefined : micLine(bot.name);
  const rest = view.phase !== "speaking" && !hears;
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
    <div ref={followCallHeight} className="call-top" data-testid="call-top">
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
      >
        <span
          className="call-face"
          data-testid="call-face"
          style={voice ? { transform: `scale(${(1 + voice * 0.08).toFixed(3)})` } : undefined}
        >
          <Avatar bot={bot} />
        </span>
        <span className="call-who">
          <bdi ref={measureName} className="call-name" title={nameClipped ? bot.name : undefined}>
            {bot.name}
          </bdi>
          <span className="call-state" data-testid="call-state">
            <span className="call-time" data-testid="call-time">
              <Elapsed since={view.since} />
            </span>
            <span aria-hidden="true"> · </span>
            <span
              className="call-word"
              data-tone={
                view.muted || (view.asking && view.phase !== "speaking")
                  ? "muted"
                  : starting
                    ? "starting"
                    : view.phase
              }
            >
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
      <div className="call-under">
        <p
          className="call-hears"
          role="status"
          data-testid="call-hears"
          data-muted={view.muted || undefined}
          data-unbroken={(visibleLine.includes(micName) && !/\s/u.test(micName)) || undefined}
          title={fullLine ?? (lineClipped ? visibleLine : undefined)}
        >
          {hears && <span className="call-hears-dot" aria-hidden="true" />}
          <span
            ref={measureLine}
            className="call-hears-text"
            // Not announced while the microphone is on its way: the next line says it is on.
            aria-hidden={fullLine || starting ? true : undefined}
          >
            {visibleLine}
          </span>
          {fullLine && <span className="visually-hidden">{fullLine}</span>}
        </p>
        {view.phase === "speaking" && (
          <StopReading onStop={call.stopReading} escape={!call.sheet} />
        )}
      </div>
    </div>
  );
}

/**
 * Escape for a part of the call on screen, wherever focus is. A picker or menu above it takes the
 * press first, and the window's shortcuts never see one taken here. `onEscape` says false to leave
 * the press alone. `first`: before the part of the window that has focus.
 */
function useEscape(
  part: RefObject<HTMLElement | null>,
  onEscape: (() => void | false) | null,
  first = false,
) {
  useEffect(() => {
    if (!onEscape) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat
      )
        return;
      if (
        document.querySelector('[role="menu"], dialog[open], [aria-modal="true"]') ||
        part.current?.closest("[inert]")
      )
        return;
      if (onEscape() === false) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("keydown", escape, first);
    return () => document.removeEventListener("keydown", escape, first);
  }, [part, onEscape, first]);
}

/**
 * Stops the reply being read aloud. It goes with the reading, and focus on it moves to the strip.
 * `escape`: Escape does the same, also from the message box. From an empty one it comes before the
 * box's own Escape, which stops the run: that takes a second press. Any other field keeps its own.
 */
function StopReading({ onStop, escape }: { onStop: () => void; escape: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const onEscape = useCallback(() => {
    const field = document.activeElement?.closest("input, textarea, select, [contenteditable]");
    if (field && !field.matches(".composer-input")) return false;
    onStop();
  }, [onStop]);
  const onEmptyBox = useCallback(() => {
    const box = document.activeElement;
    if (!(
      box instanceof HTMLTextAreaElement &&
      box.matches(".composer-input") &&
      !box.value.trim()
    ))
      return false;
    onStop();
  }, [onStop]);
  useEscape(button, escape ? onEscape : null);
  useEscape(button, escape ? onEmptyBox : null, true);
  useLayoutEffect(() => {
    const own = button.current;
    return () => {
      if (own && document.activeElement === own)
        own
          .closest(".call-top")
          ?.querySelector<HTMLButtonElement>(".call-controls [aria-pressed]")
          ?.focus();
    };
  }, []);
  return (
    <button
      ref={button}
      type="button"
      className="call-stop-reading"
      data-testid="call-stop-reading"
      title={escape ? `${CALL_SCREEN_WORDS.stopReading} (Esc)` : undefined}
      onClick={onStop}
    >
      {CALL_SCREEN_WORDS.stopReading}
    </button>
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
  // The sheet stays open as focus moves back to the field.
  useEscape(close, onClose);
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
  const view = useContext(CallViewContext);
  if (!call || view.phase !== "off" || !view.line) return null;
  const line = view.line;
  if (line.kind === "refused")
    return (
      <DictationNote
        line={line}
        openSettings={bridge.callSpeech?.openSettings?.bind(bridge.callSpeech)}
      />
    );
  return (
    <p className="dictation-line" role="status" data-testid="call-line">
      {line.kind === "ended" || (line.kind === "failed" && line.unsent)
        ? CALL_SCREEN_WORDS.ended
        : line.kind === "dropped"
          ? CALL_WORDS.dropped
          : CALL_SCREEN_WORDS.failed(line.message)}
      {line.kind === "failed" && line.language && <ChangeLanguage />}
    </p>
  );
}
