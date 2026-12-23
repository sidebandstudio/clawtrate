// A call in the chat's history: one quiet row at its start, with the messages said in it folded
// under it. Opening the row shows the exchange in place, a reply cut short marked where the person
// stopped hearing it, and the call's facts from its record. The lines stay in the document while
// the row is closed, as a run's folded updates do, so Find counts their words, and Find, a search
// result, a quote's jump and a kept reading place each open the row at the line. Good call and
// Bad call are one write each. A call still on says so, and folds what has been said so far.
import type { TaskCall, TranscriptItem } from "@clawtrate/core";
import { createContext, useContext, useId, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { CALL_WORDS, callLength, callSubject, callTime, heardSplit, saidWords } from "./calls.ts";
import { ChevronIcon, HangUpIcon, ThumbDownIcon, ThumbUpIcon, WaveIcon } from "./icons.tsx";
import { NewerNote } from "./search/found.tsx";

/**
 * The calls opened in one task's transcript, by id: a row drawn anew (an earlier page moving it
 * into another history section) opens as it was. Kept by the transcript, which is the task's.
 */
export type OpenedCalls = Set<string>;

/**
 * What a row needs of this window's call, where the host can call: Call again (null while a call
 * is on here, or where none can start), and the call this window has on, whose row opens the
 * live transcript.
 */
export type CallRowScope = {
  again: { disabled: boolean; reason: string | null; start(): void } | null;
  liveId: string | null;
  openSheet(): void;
};

export const CallRowContext = createContext<CallRowScope | null>(null);

/** One call's row, and under it the exchange, shown once the row is opened. */
export function CallRow({
  call,
  said,
  taskKey,
  bot,
  canOperate,
  announce,
  opened,
}: {
  call: TaskCall;
  said: readonly TranscriptItem[];
  taskKey: string;
  bot: string;
  /** The connection may operate the task: Good call and Bad call can be pressed. */
  canOperate: boolean;
  /** Says a refused write, as the chat's announcer does. */
  announce: (text: string) => void;
  opened: OpenedCalls;
}) {
  if (call.ended === null) return <LiveRow call={call} said={said} bot={bot} />;
  return (
    <EndedRow
      call={call}
      said={said}
      taskKey={taskKey}
      bot={bot}
      canOperate={canOperate}
      announce={announce}
      opened={opened}
    />
  );
}

/** A call still on: it says so; what was said so far stays in the document for Find. */
function LiveRow({
  call,
  said,
  bot,
}: {
  call: TaskCall;
  said: readonly TranscriptItem[];
  bot: string;
}) {
  const scope = useContext(CallRowContext);
  const words = (
    <>
      <span className="call-row-dot" aria-hidden="true" />
      <span className="call-row-name">{CALL_WORDS.onCall(bot)}</span>
    </>
  );
  return (
    <div className="call-row" data-testid="call-row" data-call={call.id} data-live="true">
      {/* This window's own call: the row opens its live transcript. */}
      {scope?.liveId === call.id ? (
        <button
          type="button"
          className="call-row-pill"
          aria-label={`${CALL_WORDS.onCall(bot)}. ${CALL_WORDS.liveTranscript}`}
          onClick={() => scope.openSheet()}
        >
          {words}
          <ChevronIcon className="call-row-chevron" />
        </button>
      ) : (
        <div className="call-row-pill" role="status">
          {words}
        </div>
      )}
      {said.length > 0 && (
        <details className="call-row-fold">
          <summary hidden />
          <div className="call-row-body" role="region" aria-label={CALL_WORDS.transcriptOf(bot)}>
            <CallLines said={said} bot={bot} />
          </div>
        </details>
      )}
    </div>
  );
}

function EndedRow({
  call,
  said,
  taskKey,
  bot,
  canOperate,
  announce,
  opened,
}: {
  call: TaskCall;
  said: readonly TranscriptItem[];
  taskKey: string;
  bot: string;
  canOperate: boolean;
  announce: (text: string) => void;
  opened: OpenedCalls;
}) {
  const bridge = useBridge();
  const [open, setOpen] = useState(() => opened.has(call.id));
  const bodyId = useId();
  const subject = callSubject(call, said);
  const length = callLength(call);
  const time = length === null ? null : callTime(length);
  const show = (next: boolean) => {
    if (next) opened.add(call.id);
    else opened.delete(call.id);
    setOpen(next);
  };
  // Only the person on a call rates it. An engine that doesn't say whose it is leaves both.
  const rated = call.yours !== false;
  // A press is one write: the feedback the record doesn't hold yet, or null to take it back.
  const rate = (feedback: "good" | "bad") =>
    void bridge
      .invoke({
        type: "callFeedback",
        key: taskKey,
        callId: call.id,
        feedback: call.feedback === feedback ? null : feedback,
      })
      .catch((error: unknown) => announce(error instanceof Error ? error.message : String(error)));
  return (
    <div
      className="call-row"
      data-testid="call-row"
      data-call={call.id}
      data-open={open || undefined}
    >
      <div className="call-row-pill">
        <button
          type="button"
          className="call-row-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => show(!open)}
        >
          <span className="call-row-glyph" aria-hidden="true">
            <HangUpIcon />
          </span>
          <span className="call-row-name">
            {CALL_WORDS.row(bot)}
            {subject && (
              <span className="call-row-subject" data-testid="call-row-subject">
                <span aria-hidden="true"> · </span>
                {subject}
              </span>
            )}
          </span>
          <WaveIcon className="call-row-wave" />
          {time && (
            <span className="call-row-time" data-testid="call-row-time">
              {time}
            </span>
          )}
          <ChevronIcon className="call-row-chevron" />
        </button>
        {rated && (
          <>
            <span className="call-row-rule" aria-hidden="true" />
            <button
              type="button"
              className="icon-button call-row-rate"
              aria-label={CALL_WORDS.good}
              title={CALL_WORDS.good}
              aria-pressed={call.feedback === "good"}
              disabled={!canOperate}
              onClick={() => rate("good")}
            >
              <ThumbUpIcon />
            </button>
            <button
              type="button"
              className="icon-button call-row-rate"
              aria-label={CALL_WORDS.bad}
              title={CALL_WORDS.bad}
              aria-pressed={call.feedback === "bad"}
              disabled={!canOperate}
              onClick={() => rate("bad")}
            >
              <ThumbDownIcon />
            </button>
          </>
        )}
      </div>
      {/* Opened by the row's button, and by Find or a jump to a line inside, which open the fold. */}
      <details
        id={bodyId}
        className="call-row-fold"
        open={open}
        onToggle={(event) => {
          const now = event.currentTarget.open;
          if (now !== open) show(now);
        }}
      >
        <summary hidden />
        <div
          className="call-row-body"
          role="region"
          aria-label={CALL_WORDS.transcriptOf(bot)}
          data-testid="call-row-body"
        >
          {said.length > 0 && <CallLines said={said} bot={bot} />}
          <div className="call-row-foot">
            <p className="call-row-facts">
              <span>
                {time ? `${time} · ` : ""}
                {CALL_WORDS.voice(call.voice)}
              </span>
              <span>{CALL_WORDS.audio}</span>
              <span>{CALL_WORDS.kept}</span>
            </p>
            {call.ended === "disconnected" && <p className="call-row-note">{CALL_WORDS.dropped}</p>}
            {call.incomplete && <p className="call-row-note">{CALL_WORDS.incomplete}</p>}
            <CallAgain />
          </div>
        </div>
      </details>
    </div>
  );
}

/**
 * The exchange, a line each: who said it, and the words; a cut reply up to where it was heard.
 * Each line is its message's place in the chat (`data-item`, `data-message`), as a turn is.
 */
export function CallLines({ said, bot }: { said: readonly TranscriptItem[]; bot: string }) {
  return (
    <ol className="call-lines" data-testid="call-lines">
      {said.map((item) => {
        const bots = item.role === "assistant";
        const { heard, rest } = bots ? heardSplit(item) : { heard: saidWords(item), rest: "" };
        return (
          <li
            key={item.id}
            className="call-line"
            data-who={bots ? "bot" : "you"}
            data-item={item.id}
            data-message={item.messageId}
            data-words={heard !== "" || undefined}
          >
            <span className="call-line-who">{bots ? bot : CALL_WORDS.you}</span>
            <span className="call-line-words">
              {heard}
              {rest && (
                <span className="call-line-cut" data-testid="call-line-cut">
                  {" · "}
                  {CALL_WORDS.cutOff}
                </span>
              )}
            </span>
            <NewerNote message={item.messageId} />
          </li>
        );
      })}
    </ol>
  );
}

/** Call again: a new call on this task, where one can start here. */
function CallAgain() {
  const again = useContext(CallRowContext)?.again;
  if (!again) return null;
  return (
    <button
      type="button"
      className="button call-row-again"
      data-testid="call-again"
      data-size="sm"
      aria-disabled={again.disabled || undefined}
      aria-description={again.reason ?? undefined}
      title={again.reason ?? undefined}
      onClick={() => {
        if (!again.disabled) again.start();
      }}
    >
      {CALL_WORDS.again}
    </button>
  );
}
