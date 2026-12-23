// "Let a new device in?": the question about a device that waits for a yes on the engine in use
// (`ClawtrateState.joining`), on every connected device that may answer. It opens by itself once
// (`opens.ts`), closing it answers nothing, and its row in "Needs you" opens it again. It goes when
// the request does, with a line that says why.
import type { JoinAnswer, JoinRequest } from "@clawtrate/core";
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
import { isDictating } from "../Dictation.tsx";
import { clockTime, machineName } from "../format.ts";
import { CloseIcon } from "../icons.tsx";
import { LET_IN_WORDS as W } from "../join-words.ts";
import { useSettled } from "../JoinWait.tsx";
import { opensItself, TYPING_MS } from "./opens.ts";

const NONE: readonly JoinRequest[] = [];

const Question = createContext<{
  requests: readonly JoinRequest[];
  ask: (request: JoinRequest) => void;
  notice: string | null;
  dismiss: () => void;
}>({ requests: NONE, ask: () => {}, notice: null, dismiss: () => {} });

/** The devices that wait, for "Needs you", and what opens one's question. */
export const useJoinQuestion = () => useContext(Question);

const FIELD = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
/** What a press opened and hasn't closed: a dialog, a menu or a list. */
const OPENED =
  "dialog[open], [role='dialog'], [role='menu'], [role='listbox'], [aria-haspopup][aria-expanded='true']";

/** Adds `value`. Bound: the latest 32. */
function keep(kept: Set<string>, value: string): void {
  kept.add(value);
  for (const oldest of kept) {
    if (kept.size <= 32) break;
    kept.delete(oldest);
  }
}
const answerKey = (id: string, yes: boolean) => `${id} ${yes}`;

/** Whether the person is typing or dictating, or has a press, a menu or a dialog under way, as asked. */
export function useBusy(): () => boolean {
  const typedAt = useRef(-Infinity);
  const pressed = useRef(false);
  useEffect(() => {
    const typed = () => (typedAt.current = performance.now());
    const down = () => (pressed.current = true);
    const up = () => (pressed.current = false);
    // The window's own, not that of a field the press takes the keyboard from.
    const left = (event: FocusEvent) => event.target === window && up();
    const on = { capture: true, passive: true };
    window.addEventListener("input", typed, on);
    window.addEventListener("pointerdown", down, on);
    for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, up, on);
    window.addEventListener("blur", left, on);
    return () => {
      window.removeEventListener("input", typed, on);
      window.removeEventListener("pointerdown", down, on);
      for (const end of ["pointerup", "pointercancel"]) window.removeEventListener(end, up, on);
      window.removeEventListener("blur", left, on);
    };
  }, []);
  return useCallback(
    () =>
      pressed.current ||
      isDictating() ||
      // A bot's page, whose typing never reaches this window.
      document.activeElement?.tagName === "IFRAME" ||
      (performance.now() - typedAt.current < TYPING_MS &&
        document.activeElement?.closest(FIELD) != null) ||
      [...document.querySelectorAll(OPENED)].some((each) => each.getClientRects().length > 0),
    [],
  );
}

export function JoinQuestionProvider({
  fallbackFocus,
  children,
}: {
  /** Where the keyboard goes when what opened the question has gone. */
  fallbackFocus: () => HTMLElement | undefined;
  children: ReactNode;
}) {
  const bridge = useBridge();
  const { joining, connection } = useClawtrateState();
  const engine = connection.gatewayId;
  const [open, setOpen] = useState<{ request: JoinRequest; engine: string | null } | null>(null);
  const [notice, setNotice] = useState<{ line: string; engine: string | null } | null>(null);
  const [announcer, announce] = useAnnouncer();
  const busy = useBusy();
  /** The devices it took note of (`opensItself`), and every one it was shown waiting. */
  const seen = useRef(new Set<string>());
  const listed = useRef(new Set<string>());
  /** The answers sent from here that the engine may have taken, their reply lost or on its way. */
  const sent = useRef(new Set<string>());
  const noAt = useRef<number | null>(null);
  /** Each no those minutes have counted from. */
  const counted = useRef(new Set<string>());
  const answered = joining?.answered;

  // A no to a device this window was shown waiting, given here or on another device.
  // Told again with each change to the devices waiting, and after another computer was in use: the
  // ten minutes count from the first time.
  const declined = answered?.yes === false ? answered.id : null;
  useEffect(() => {
    if (declined === null || counted.current.has(declined) || !listed.current.has(declined)) return;
    keep(counted.current, declined);
    noAt.current = Date.now();
  }, [declined]);

  const ask = useCallback(
    (request: JoinRequest) => {
      setNotice(null);
      setOpen({ request, engine });
    },
    [engine],
  );
  useEffect(() => {
    if (joining === undefined) return;
    for (const { id } of joining.requests) keep(listed.current, id);
    const look = () => {
      const moment = {
        now: Date.now(),
        inUse: document.hasFocus(),
        busy: busy(),
        noAt: noAt.current,
      };
      const { noted, open: opens } = opensItself(joining, seen.current, moment);
      for (const { id } of noted) keep(seen.current, id);
      if (opens) ask(opens);
    };
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [joining, busy, ask]);

  /** Closes the question about `id`, never another one opened since. */
  const close = useCallback(
    (id: string) => setOpen((open) => (open?.request.id === id ? null : open)),
    [],
  );
  const answer = useCallback(
    async (id: string, yes: boolean) => {
      const key = answerKey(id, yes);
      const before = sent.current.has(key);
      keep(sent.current, key);
      const said = await bridge
        .invoke({ type: "answerJoin", requestId: id, yes })
        .catch(() => ({ kind: "failed" }) as const);
      if (said.kind === "refused" && !before) sent.current.delete(key);
      return said;
    },
    [bridge],
  );
  /** It went while its question was open: what is known of why. */
  const went = useCallback(
    (id: string) => {
      close(id);
      const known = answered?.id === id;
      if (known && sent.current.has(answerKey(id, answered.yes))) return;
      const line = known ? W.answered : W.gone;
      setNotice({ line, engine });
      announce(line);
    },
    [answered, engine, close, announce],
  );
  // Another engine's devices: nothing is said of the one before.
  if (open !== null && open.engine !== engine) setOpen(null);
  if (notice !== null && notice.engine !== engine) setNotice(null);

  const requests = joining?.requests ?? NONE;
  // Only the engine's own word ends it: not a connection that is lost for a while.
  const heard = connection.status === "connected";
  const line = notice?.line ?? null;
  const value = useMemo(
    () => ({ requests, ask, notice: line, dismiss: () => setNotice(null) }),
    [requests, ask, line],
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
      {/* There before anything is said, on an engine where a device waits. */}
      {(joining !== undefined || open !== null || notice !== null) && announcer}
      {open !== null && (
        <JoinQuestion
          key={open.request.id}
          request={open.request}
          waiting={!heard || requests.some(({ id }) => id === open.request.id)}
          letIn={joining?.letIn === true}
          computer={machineName(connection)}
          fallbackFocus={focus}
          onAnswer={answer}
          onClose={close}
          onWent={went}
        />
      )}
    </Question.Provider>
  );
}

function JoinQuestion({
  request,
  waiting,
  letIn,
  computer,
  fallbackFocus,
  onAnswer,
  onClose,
  onWent,
}: {
  request: JoinRequest;
  /** It still waits, as the engine last said. */
  waiting: boolean;
  letIn: boolean;
  computer: string;
  fallbackFocus: { readonly current: HTMLElement | null };
  onAnswer: (id: string, yes: boolean) => Promise<JoinAnswer>;
  onClose: (id: string) => void;
  onWent: (id: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [before, after] = W.asked(computer, clockTime(request.askedAt));
  // While an answer is on its way, its own outcome says how the request went.
  useEffect(() => {
    if (!waiting && !sending) onWent(request.id);
  }, [waiting, sending, request.id, onWent]);
  const close = () => onClose(request.id);
  const answer = (yes: boolean) => {
    if (sending) return;
    setFailed(null);
    setSending(true);
    void onAnswer(request.id, yes).then((said) => {
      if (said.kind === "answered") return close();
      setFailed(said.kind === "refused" ? said.reason : W.failed);
      setSending(false);
    });
  };
  return (
    <Dialog
      kind="confirm"
      role="alertdialog"
      labelledBy="join-question-title"
      describedBy="join-question-line"
      fallbackFocus={fallbackFocus}
      onClose={close}
      testId="join-question"
      focusSelf
    >
      <div className="b-confirm join-question">
        <div className="mh-remove-head">
          <h2 id="join-question-title">{W.title}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            title="Close"
            onClick={close}
          >
            <CloseIcon />
          </button>
        </div>
        <p id="join-question-line">
          {before}
          <bdi>{request.name}</bdi>
          {after}
          {!letIn && ` ${W.elsewhere}`}
        </p>
        {failed !== null && (
          <p className="form-error" role="alert">
            {failed}
          </p>
        )}
        <Answers key={String(letIn)} letIn={letIn} sending={sending} onAnswer={answer} />
      </div>
    </Dialog>
  );
}

/** Its buttons, which ignore a press in their first half second. */
function Answers({
  letIn,
  sending,
  onAnswer,
}: {
  letIn: boolean;
  sending: boolean;
  onAnswer: (yes: boolean) => void;
}) {
  const settled = useSettled();
  const button = (yes: boolean) => (
    <button
      type="button"
      className="button"
      data-variant={yes ? "primary" : undefined}
      aria-disabled={sending || undefined}
      onClick={() => {
        if (settled()) onAnswer(yes);
      }}
    >
      {yes ? W.letIn : W.no}
    </button>
  );
  return (
    <div className="b-actions">
      {button(false)}
      {letIn && button(true)}
    </div>
  );
}

/** Why a question went by itself, in the rail until it is put away; the announcer has said it. */
export function JoinNotice() {
  const { notice, dismiss } = useJoinQuestion();
  return <RailNotice line={notice} onDismiss={dismiss} testId="join-notice" />;
}

/** A line about a question, in the rail; nothing while there is none. */
export function RailNotice({
  line,
  onDismiss,
  testId,
}: {
  line: string | null;
  onDismiss: () => void;
  testId: string;
}) {
  if (line === null) return null;
  return (
    <div className="rail-notice" data-tone="info" data-testid={testId}>
      <span>{line}</span>
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Dismiss"
        onClick={onDismiss}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
