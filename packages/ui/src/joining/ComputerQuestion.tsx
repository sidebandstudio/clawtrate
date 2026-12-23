// "Add pi to your computers?": the question about a change to this app's computers that a bot on
// another computer asks for (`ClawtrateState.computerAsks`). It opens by itself as the question about
// a device does (`opens.ts`), closing it answers nothing, and its row in "Needs you" opens it again.
import type { ComputerAsk, ComputerAskAnswer } from "@clawtrate/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { useAnnouncer } from "../bots/parts.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import { LET_IN_WORDS } from "../join-words.ts";
import { useSettled } from "../JoinWait.tsx";
import { useNow } from "../usage/parts.tsx";
import { COMPUTER_ASK_WORDS as W } from "./computer-words.ts";
import { RailNotice, useBusy } from "./JoinQuestion.tsx";
import { minutesLeft, opensItself } from "./opens.ts";

const Question = createContext<{
  ask: ComputerAsk | null;
  open: (ask: ComputerAsk) => void;
  notice: string | null;
  dismiss: () => void;
}>({ ask: null, open: () => {}, notice: null, dismiss: () => {} });

/** The question that waits, for "Needs you", and what opens it. */
export const useComputerQuestion = () => useContext(Question);

export function ComputerQuestionProvider({
  fallbackFocus,
  children,
}: {
  /** Where the keyboard goes when what opened the question has gone. */
  fallbackFocus: () => HTMLElement | undefined;
  children: ReactNode;
}) {
  const bridge = useBridge();
  const { computerAsks } = useClawtrateState();
  const ask = computerAsks?.ask ?? null;
  const notDone = computerAsks?.notDone;
  const [shown, setShown] = useState<ComputerAsk | null>(null);
  const [gone, setGone] = useState(false);
  /** The change that didn't work whose line was put away. */
  const [putAway, setPutAway] = useState<string | null>(null);
  const [announcer, announce] = useAnnouncer();
  const busy = useBusy();
  /** The questions it took note of (`opensItself`), and those its notification opened. */
  const seen = useRef(new Set<string>());
  const chosen = useRef(new Set<string>());

  const open = useCallback((ask: ComputerAsk) => {
    setGone(false);
    setShown(ask);
  }, []);
  useEffect(() => {
    if (ask === null) return;
    const look = () => {
      const now = Date.now();
      const inUse = document.hasFocus();
      if (ask.chosen && inUse && !chosen.current.has(ask.id)) {
        chosen.current.add(ask.id);
        seen.current.add(ask.id);
        return open(ask);
      }
      const { noted, open: opens } = opensItself({ letIn: true, requests: [ask] }, seen.current, {
        ...{ now, inUse, busy: busy() },
        noAt: ask.quiet ? now : null,
      });
      for (const { id } of noted) seen.current.add(id);
      if (opens) open(opens);
    };
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [ask, busy, open]);

  const close = useCallback(() => setShown(null), []);
  /** It went while it was open here, with no answer from here. */
  const went = useCallback(() => {
    setShown(null);
    setGone(true);
    announce(W.gone);
  }, [announce]);
  const failed = notDone !== undefined && notDone.id !== putAway ? W.notDone(notDone) : null;
  useEffect(() => {
    if (failed !== null) announce(failed);
  }, [failed, announce]);

  const notice = failed ?? (gone ? W.gone : null);
  const value = useMemo(
    () => ({
      ...{ ask, open, notice },
      dismiss: () => {
        setGone(false);
        setPutAway(notDone?.id ?? null);
      },
    }),
    [ask, open, notice, notDone],
  );
  const focus = useMemo(
    () => ({
      get current() {
        return fallbackFocus() ?? null;
      },
    }),
    [fallbackFocus],
  );
  return (
    <Question.Provider value={value}>
      {children}
      {/* There before anything is said. */}
      {(computerAsks !== undefined || shown !== null || notice !== null) && announcer}
      {shown !== null && (
        <ComputerQuestion
          key={shown.id}
          ask={shown}
          waiting={ask?.id === shown.id}
          fallbackFocus={focus}
          onAnswer={(yes) =>
            bridge
              .invoke({ type: "answerComputerAsk", askId: shown.id, yes })
              .catch(() => ({ kind: "failed" }) as const)
          }
          onClose={close}
          onWent={went}
        />
      )}
    </Question.Provider>
  );
}

function ComputerQuestion({
  ask,
  waiting,
  fallbackFocus,
  onAnswer,
  onClose,
  onWent,
}: {
  ask: ComputerAsk;
  /** It still waits, as the app last said. */
  waiting: boolean;
  fallbackFocus: { readonly current: HTMLElement | null };
  onAnswer: (yes: boolean) => Promise<ComputerAskAnswer>;
  onClose: () => void;
  onWent: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  // While an answer is on its way, its own outcome says how the question went.
  useEffect(() => {
    if (!waiting && !sending) onWent();
  }, [waiting, sending, onWent]);
  const answer = (yes: boolean) => {
    if (sending) return;
    setFailed(false);
    setSending(true);
    void onAnswer(yes).then(({ kind }) => {
      if (kind === "answered") return onClose();
      if (kind === "gone") return onWent();
      setFailed(true);
      setSending(false);
    });
  };
  const [before, name, after] = W.title(ask);
  const [asks, from, unless] = W.from(ask);
  return (
    <Dialog
      kind="confirm"
      role="alertdialog"
      labelledBy="computer-question-title"
      describedBy="computer-question-from computer-question-facts"
      fallbackFocus={fallbackFocus}
      onClose={onClose}
      testId="computer-question"
      focusSelf
    >
      <div className="b-confirm join-question">
        <div className="mh-remove-head">
          <h2 id="computer-question-title">
            {before}
            <bdi>{name}</bdi>
            {after}
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            title="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <p id="computer-question-from">
          {asks}
          <bdi>{from}</bdi>
          {unless}
        </p>
        <div id="computer-question-facts">
          {W.facts(ask).map((fact) => (
            <p key={fact}>{fact}</p>
          ))}
          {ask.what === "add" && (
            <p>
              {W.address}
              <bdi>{ask.address}</bdi>
            </p>
          )}
        </div>
        {failed && (
          <p className="form-error" role="alert">
            {LET_IN_WORDS.failed}
          </p>
        )}
        <Answers ask={ask} sending={sending} onAnswer={answer} />
      </div>
    </Dialog>
  );
}

/** Its buttons, which ignore a press in their first half second on top of any other dialog. */
function Answers({
  ask,
  sending,
  onAnswer,
}: {
  ask: ComputerAsk;
  sending: boolean;
  onAnswer: (yes: boolean) => void;
}) {
  const settled = useSettled();
  return (
    <div className="b-actions">
      <button
        type="button"
        className="button"
        aria-disabled={sending || undefined}
        onClick={() => {
          if (settled()) onAnswer(false);
        }}
      >
        {W.no}
      </button>
      <button
        type="button"
        className="button"
        data-variant={ask.what === "add" ? "primary" : undefined}
        data-tone={ask.what === "add" ? undefined : "danger"}
        aria-disabled={sending || undefined}
        onKeyDown={(event) => {
          // Enter never says yes: it may be meant for what the person was writing. Space does.
          if (event.key === "Enter") event.preventDefault();
        }}
        onClick={() => {
          if (settled()) onAnswer(true);
        }}
      >
        {W.yes(ask)}
      </button>
    </div>
  );
}

/** The question as a row at the top of "Needs you": it opens it again. */
export function ComputerRow({
  ask,
  onOpen,
}: {
  ask: ComputerAsk;
  onOpen: (ask: ComputerAsk) => void;
}) {
  const left = LET_IN_WORDS.left(minutesLeft(ask.expiresAt, useNow()));
  const title = W.row(ask);
  return (
    <li>
      <button
        type="button"
        className="rail-need"
        data-testid="rail-computer"
        aria-haspopup="dialog"
        aria-label={`${title} ${W.asked}${ask.from}, ${left}.`}
        onClick={() => onOpen(ask)}
      >
        <span className="rail-need-decision" aria-hidden="true">
          {title}
        </span>
        <span className="rail-need-from" data-left aria-hidden="true">
          <bdi>
            {W.asked}
            {ask.from}
          </bdi>
          <span>· {left}</span>
        </span>
      </button>
    </li>
  );
}

/** Why the question went, or that what the person allowed didn't work, until it is put away. */
export function ComputerNotice() {
  const { notice, dismiss } = useComputerQuestion();
  return <RailNotice line={notice} onDismiss={dismiss} testId="computer-notice" />;
}
