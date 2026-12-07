// What "Your Claude plan" (ClaudePlan.tsx) and its offer where a person is stuck
// (ClaudePlanOffer.tsx) share (#1657): the host's check of Claude Code, the moves the host says
// stand on the gateway the page was opened on (Undo's only source), the card a confirmed move ends
// in, Set up where Claude Code isn't found, Sign in where it is signed out, and the links to
// Anthropic's own pages.

import type {
  ClaudeCodeCheck,
  ClaudeCodeMove,
  ClaudeCodeSetUpState,
  ClaudeCodeShown,
  ClaudeCodeSignInEnd,
} from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useBridge } from "../bridge.tsx";
import { CheckIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { screenStamp, type ShownStamp } from "../stamp.ts";
import { Note } from "./parts.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

/** Anthropic's own pages for installing Claude Code and signing in to it. */
export const SETUP_PAGE = "https://code.claude.com/docs/en/setup";
export const SIGN_IN_PAGE = "https://code.claude.com/docs/en/authentication";

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * A link to Claude Code's own page, drawn as a link (rule 9: a link stays a link), with where it
 * goes after it on the same line.
 */
export function PlanLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <span className="b-plan-link">
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>{" "}
      <span className="b-hint">({W.offerWhere})</span>
    </span>
  );
}

/**
 * The host's check, asked as the page opens and again on Check again: each answer with the ask it
 * answers, so Check again shows the look until its own answer comes (`last` is the answer before
 * it). `refresh` asks again and keeps the last answer shown until the new one comes (after Sign
 * in); `drop` throws away the answer of the ask out now when it comes, and the last stays shown.
 * `pending`: an ask is out and its answer hasn't come.
 */
export function useClaudeCodeCheck(hello: number | null = null): {
  check: ClaudeCodeCheck | null;
  last: ClaudeCodeCheck | null;
  pending: boolean;
  again: () => void;
  refresh: () => void;
  drop: () => void;
} {
  const bridge = useBridge();
  const [answer, setAnswer] = useState<{ asked: number; check: ClaudeCodeCheck } | null>(null);
  const [ask, setAsk] = useState({ asked: 0, quiet: false });
  const { asked } = ask;
  const askedNow = useRef(asked);
  const dropped = useRef<number | null>(null);
  useLayoutEffect(() => {
    askedNow.current = asked;
  });
  // A new handshake (F-681): what the card showed is for the connection before, so it asks again,
  // and a press is one step from a fresh one. Nothing is drawn from the old answer meanwhile.
  const [helloSeen, setHelloSeen] = useState(hello);
  if (hello !== helloSeen) {
    setHelloSeen(hello);
    setAsk((was) => ({ asked: was.asked + 1, quiet: false }));
  }
  useEffect(() => {
    let current = true;
    const take = (check: ClaudeCodeCheck) =>
      current && dropped.current !== asked && setAnswer({ asked, check });
    bridge
      .invoke({ type: "checkClaudeCode" })
      .then(take, () => take({ status: "unknown", version: null, plan: null }));
    return () => {
      current = false;
    };
  }, [bridge, asked]);
  return {
    check: answer && (answer.asked === asked || ask.quiet) ? answer.check : null,
    last: answer?.check ?? null,
    pending: answer?.asked !== asked,
    again: () => setAsk((was) => ({ asked: was.asked + 1, quiet: false })),
    refresh: () => setAsk((was) => ({ asked: was.asked + 1, quiet: true })),
    drop: () => void (dropped.current = askedNow.current),
  };
}

/** Sign in on a card: not pressed, its wait on the host, or ended without the plan. */
export type SignInPhase = "idle" | "waiting" | "unfinished";

/** Ends of the host's wait the card says didn't finish; any other, the check after it says. */
const UNFINISHED: ReadonlyArray<ClaudeCodeSignInEnd["ended"]> = [
  "unfinished",
  "cancelled",
  "stopped",
];

/**
 * Sign in, from a card opened on `openedOn`: the host starts Claude Code's own sign-in and answers
 * once its wait ends. The card turns to found only by the check asked after it (`refresh`), never
 * by the end itself, and that check is the attempt's: Cancel throws its answer away (`drop`), as
 * the card's going does, and a later answer of the host for a press left behind changes nothing.
 * A card that goes while its press waits on the host cancels it there.
 */
export function useClaudeCodeSignIn(
  openedOn: ShownStamp,
  {
    check,
    refresh,
    drop,
  }: Pick<ReturnType<typeof useClaudeCodeCheck>, "check" | "refresh" | "drop">,
) {
  const bridge = useBridge();
  const [phase, setPhase] = useState<SignInPhase | "settling">("idle");
  const press = useRef(0);
  /** What the card waits on: the host's sign-in, or the check after it. */
  const waiting = useRef<"host" | "check" | null>(null);
  const live = useRef(true);
  const sendCancel = useCallback(async () => {
    try {
      const stamp = await screenStamp(bridge, openedOn);
      await bridge.invoke({ type: "cancelClaudeCodeSignIn", stamp });
    } catch {
      // Nothing of it is going on that gateway now.
    }
  }, [bridge, openedOn]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      // The card stops waiting, and so does the host.
      if (waiting.current === "host") void sendCancel();
      waiting.current = null;
    };
  }, [sendCancel]);
  // The check asked after the wait has answered: the card says what it found.
  const [settledOn, setSettledOn] = useState(check);
  if (check !== settledOn) {
    setSettledOn(check);
    if (phase === "settling") setPhase("idle");
  }
  useEffect(() => {
    if (phase !== "settling" && waiting.current === "check") waiting.current = null;
  }, [phase]);
  const start = async () => {
    const id = ++press.current;
    waiting.current = "host";
    setPhase("waiting");
    let end: ClaudeCodeSignInEnd | null;
    try {
      const stamp = await screenStamp(bridge, openedOn);
      end = await bridge.invoke({ type: "signInClaudeCode", stamp });
    } catch {
      end = null;
    }
    if (!live.current || press.current !== id) return;
    if (end === null || UNFINISHED.includes(end.ended)) {
      waiting.current = null;
      setPhase("unfinished");
    } else {
      // Shown waiting until the check after it answers, then what it found.
      waiting.current = "check";
      setPhase("settling");
      refresh();
    }
  };
  const cancel = () => {
    press.current++;
    // The check after the wait, when it is out, is this attempt's: its answer is thrown away.
    if (waiting.current === "check") drop();
    else void sendCancel();
    waiting.current = null;
    setPhase("unfinished");
  };
  return {
    phase: phase === "settling" ? ("waiting" as const) : phase,
    start: () => void start(),
    cancel,
    /** The card leaves the screen: a press it waits for is cancelled. */
    leave: () => {
      if (waiting.current) cancel();
    },
  };
}

/** How often a card with an install under way asks the host and the check again. */
export const SET_UP_POLL_MS = 5_000;

/** What the host said now; a read that failed keeps what it said last, and a first, nothing to start. */
const kept =
  (now: ClaudeCodeSetUpState | null) =>
  (was: ClaudeCodeSetUpState | null): ClaudeCodeSetUpState =>
    now ?? was ?? { phase: "none", available: false };

/**
 * Set up, from a card opened on `openedOn` where the check finds no Claude Code: what the host says
 * of an install (`claudeCodeSetUp`), asked as the card opens and after a press, and while one is
 * under way every `SET_UP_POLL_MS`, then the check, which alone moves the card on when it finds
 * Claude Code. A read after a press or a tick is shown only once the check asked after it has
 * answered: until then the card says installing, so an end never offers Try again on a look from
 * before it. A read that fails keeps what the host said last, and the tick goes on. The install
 * outlives the card: leaving it ends nothing.
 */
export function useClaudeCodeSetUp(
  openedOn: ShownStamp,
  { refresh, pending }: Pick<ReturnType<typeof useClaudeCodeCheck>, "refresh" | "pending">,
) {
  const bridge = useBridge();
  const [state, setState] = useState<ClaudeCodeSetUpState | null>(null);
  /** A read is waiting on the check asked after it. */
  const [settling, setSettling] = useState(false);
  if (settling && !pending) setSettling(false);
  const live = useRef(true);
  const read = useCallback(async (): Promise<ClaudeCodeSetUpState | null> => {
    try {
      return await bridge.invoke({ type: "claudeCodeSetUp" });
    } catch {
      return null;
    }
  }, [bridge]);
  /** The read, then the check after it: set together, so no render shows the read before it. */
  const settle = (now: ClaudeCodeSetUpState | null) => {
    setState(kept(now));
    setSettling(true);
    refresh();
  };
  useEffect(() => {
    live.current = true;
    void read().then((now) => live.current && setState(kept(now)));
    return () => void (live.current = false);
  }, [read]);
  const installing = state?.phase === "installing";
  // Five seconds after the last answer, never while a check is still out: a look slower than the
  // tick is waited for, and its answer is shown, so the card moves on once Claude Code is there.
  useEffect(() => {
    if (!installing || pending) return;
    const timer = setTimeout(
      () => void read().then((now) => live.current && settle(now)),
      SET_UP_POLL_MS,
    );
    return () => clearTimeout(timer);
    // `settle` asks with `refresh`, the check's own, which changes with each render; the timer
    // takes the one of the render that set it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installing, pending, read]);
  const [pressing, setPressing] = useState(false);
  const start = async () => {
    setPressing(true);
    let started = false;
    try {
      const stamp = await screenStamp(bridge, openedOn);
      ({ started } = await bridge.invoke({ type: "setUpClaudeCode", stamp }));
    } catch {
      // Refused here: what the host says next is what the card shows.
    }
    if (!live.current) return;
    const now = await read();
    if (!live.current) return;
    // A start the host accepted is under way even when the read after it fails.
    settle(now ?? (started ? { phase: "installing" } : null));
    setPressing(false);
  };
  return {
    state: pressing || settling ? ({ phase: "installing" } as const) : state,
    start: () => void start(),
  };
}

/**
 * Claude Code not found on this Mac (the product desk's rule 10). Where Set up may be offered: the
 * state and Set up, filled where Sign in is; under way, the shimmering line, which takes focus, and
 * nothing to press; not found at the end, a cause only when it says more than the title, Try again
 * (filled) only when the app saw the installer end, Check again (the ordinary button) and Claude Code's
 * setup page. Where it may not (no lock, or not the Mac app): today's words and the link. One live
 * region, there from the start, so each change is said once; focus goes to each face's action.
 */
export function NotFoundNote({
  setUp,
  checkAgain,
  link,
}: {
  setUp: ReturnType<typeof useClaudeCodeSetUp>;
  checkAgain: () => void;
  /** Claude Code's own setup page, as the card draws its links. */
  link: ReactNode;
}) {
  const { state } = setUp;
  const tipId = useId();
  const button = (
    label: string,
    onClick: () => void,
    /** Filled, or the ordinary button (rule 8: its fill shows on the card). */
    variant: "primary" | null,
    focus: boolean,
  ) => (
    <button
      type="button"
      className="button"
      data-variant={variant ?? undefined}
      data-size="sm"
      data-plan-focus={focus ? "" : undefined}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const installing = state?.phase === "installing";
  const unfinished = state?.phase === "unfinished" ? state : null;
  const offered = state?.phase === "none" && state.available;
  const title = installing ? W.installing : unfinished ? W.setUpUnfinished : W.offerNotFound;
  // One grey sentence on every face (rule 20), and its "i": the plan's limits, beside what to do
  // where the grey line is the cause. Installing has nothing to press, so no "i".
  const tip = <InfoTip id={tipId} about={title} />;
  return (
    <Note icon={false} testId="claude-plan-status">
      <div role="status">
        {installing ? (
          <>
            <p className="b-plan-wait" data-waiting="" tabIndex={-1} data-plan-focus="">
              {W.installing}
            </p>
            {/* Nothing to press while it installs (rule 10): no "i" either. */}
            <p className="b-hint">{W.installingHint}</p>
          </>
        ) : unfinished ? (
          <>
            <p>{W.setUpUnfinished}</p>
            <p className="b-hint">
              {unfinished.cause
                ? W.setUpCause(unfinished.cause)
                : unfinished.retry
                  ? W.setUpRetryHint
                  : W.setUpNoRetryHint}{" "}
              {tip}
            </p>
          </>
        ) : (
          <>
            <p>{W.offerNotFound}</p>
            <p className="b-hint">
              {offered ? W.setUpHint : W.offerNotFoundHint} {tip}
            </p>
          </>
        )}
      </div>
      <InfoCard id={tipId}>
        {unfinished?.cause?.kind === "network" && <>{W.setUpNetworkCheck} </>}
        {unfinished?.cause && <>{unfinished.retry ? W.setUpRetryHint : W.setUpNoRetryHint} </>}
        {W.planLimits}
      </InfoCard>
      {!installing && (
        <div className="b-actions">
          {unfinished ? (
            <>
              {unfinished.retry && button(W.tryAgain, setUp.start, "primary", true)}
              {button(W.checkAgain, checkAgain, null, !unfinished.retry)}
              {link}
            </>
          ) : offered ? (
            button(W.setUp, setUp.start, "primary", true)
          ) : (
            <>
              {link}
              {button(W.checkAgain, checkAgain, null, true)}
            </>
          )}
        </div>
      )}
    </Note>
  );
}

/**
 * Focus inside a card (`box`, marked `data-plan-box`) whose control goes away (Sign in pressed, a
 * plan found, Check again) is put back in it after each render: on its `[data-plan-focus]`, else
 * the card itself. Focus a person moved elsewhere, by keyboard or pointer, stays there.
 */
export function useFocusStays(box: RefObject<HTMLElement | null>) {
  const inside = useRef(false);
  useEffect(() => {
    const within = (target: EventTarget | null) =>
      target instanceof Element && target.closest("[data-plan-box]") !== null;
    const focusin = (event: FocusEvent) => void (inside.current = within(event.target));
    const pointer = (event: PointerEvent) => {
      if (!within(event.target)) inside.current = false;
    };
    document.addEventListener("focusin", focusin);
    document.addEventListener("pointerdown", pointer);
    return () => {
      document.removeEventListener("focusin", focusin);
      document.removeEventListener("pointerdown", pointer);
    };
  }, []);
  useLayoutEffect(() => {
    const active = document.activeElement;
    const at = box.current;
    // Focus left on the card's own wrapper counts as lost, so the face's action can take it.
    if (!inside.current || (active && active !== document.body && active !== at)) return;
    (at?.querySelector<HTMLElement>("[data-plan-focus]") ?? at)?.focus();
  });
}

/**
 * Claude Code installed and signed out, with Sign in (the product desk's rule 10): the state and
 * Sign in; while it waits, the shimmering line and Cancel; not finished, why, with Sign in, Check
 * again and Claude Code's own page. Sign in is the page's filled button: wherever the card shows,
 * it is the only thing to act on there (the plan's tile's own screen, Settings). Its words sit in
 * one live region, there from the start, so each change is said once. The phase's own button is
 * where focus goes back to when the one it was on goes.
 */
export function SignedOutNote({
  signIn,
  checkAgain,
  link,
}: {
  signIn: ReturnType<typeof useClaudeCodeSignIn>;
  checkAgain: () => void;
  /** Claude Code's own page on signing in, as the card draws its links. */
  link: ReactNode;
}) {
  // The card gone from the screen (Back from Claude's tile, the plan found elsewhere) stops waiting.
  const leave = useRef(signIn.leave);
  useLayoutEffect(() => {
    leave.current = signIn.leave;
  });
  useEffect(() => () => leave.current(), []);
  const { phase } = signIn;
  const tipId = useId();
  return (
    <Note icon={false} testId="claude-plan-status">
      <div role="status">
        <p>{phase === "unfinished" ? W.signInUnfinished : W.offerSignedOut}</p>
        <p
          className={phase === "waiting" ? "b-plan-wait" : "b-hint"}
          data-waiting={phase === "waiting" ? "" : undefined}
        >
          {phase === "waiting"
            ? W.signInWaiting
            : phase === "unfinished"
              ? W.signInUnfinishedHint
              : W.signInHint}{" "}
          <InfoTip
            id={tipId}
            about={
              phase === "idle"
                ? W.signIn
                : phase === "unfinished"
                  ? W.signInUnfinished
                  : W.offerSignedOut
            }
          />
        </p>
      </div>
      {/* Behind the "i" on every face: the plan's limits, beside the privacy sentence where that is. */}
      <InfoCard id={tipId}>
        {phase === "idle" && <>{W.signInPrivate} </>}
        {W.planLimits}
      </InfoCard>
      <div className="b-actions">
        {phase === "waiting" ? (
          <button
            type="button"
            className="button"
            data-size="sm"
            data-plan-focus=""
            onClick={signIn.cancel}
          >
            {W.cancel}
          </button>
        ) : (
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="sm"
            data-plan-focus=""
            onClick={signIn.start}
          >
            {W.signIn}
          </button>
        )}
        {phase === "unfinished" && (
          <>
            <button type="button" className="button" data-size="sm" onClick={checkAgain}>
              {W.checkAgain}
            </button>
            {link}
          </>
        )}
      </div>
    </Note>
  );
}

/**
 * The moves the host says stand on the gateway the page was opened on, the latest for each bot:
 * asked as the page opens and by `ask` after every answer. The page keeps no move of its own, so
 * one made while the page was away, or kept after a refused Undo, is drawn all the same.
 */
export function useStandingMoves(openedOn: ShownStamp) {
  const bridge = useBridge();
  const live = useRef(true);
  // Set again on each setup: the development renderer's replay runs cleanup, then setup.
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  const [standing, setStanding] = useState<readonly ClaudeCodeMove[]>([]);
  const ask = useCallback(async (): Promise<readonly ClaudeCodeMove[]> => {
    let found: readonly ClaudeCodeMove[] = [];
    try {
      const stamp = await screenStamp(bridge, openedOn);
      found = await bridge.invoke({ type: "claudeCodeMoves", stamp });
    } catch {
      // Not this gateway now: none stands here.
    }
    if (live.current) setStanding(found);
    return found;
  }, [bridge, openedOn]);
  useEffect(() => void ask(), [ask]);
  return { standing, ask, live };
}

/**
 * Where a move ends: set to run on the plan once the gateway applied it, with a button to the bot's
 * own conversation; otherwise whether it applied. Undo stays whatever is said.
 */
export function MovedNote({
  name,
  move,
  shown,
  takeFocus = false,
  tryIt = true,
  said,
  undoError,
  undoing,
  onUndo,
  onMessage,
}: {
  name: string;
  move: ClaudeCodeMove;
  /**
   * What the card's own check shows now (F-681): the checked words only while the move was made
   * checked here and the gateway is still proven on this Mac; Undo only with an answer to carry.
   */
  shown: ClaudeCodeShown | null;
  /** "Send a message to try it." where the plan was checked; the pane's card leaves it to Message. */
  tryIt?: boolean;
  /**
   * It follows a press on this card: focus goes to its first action once it is drawn (Message, or
   * Undo), not to the "i", which opens its card when it takes focus.
   */
  takeFocus?: boolean;
  /** What an Undo answered while the host still lists the move (not put back): said above Undo. */
  said: string | null;
  undoError: string | null;
  undoing: boolean;
  onUndo: () => void;
  /** Opens the bot's own conversation; null where the conversations aren't shown. */
  onMessage: (() => void) | null;
}) {
  const confirmed = move.applied === "yes";
  const checked = move.onThisMac && shown?.mode === "local";
  const tipId = useId();
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!takeFocus) return;
    status.current
      ?.closest('[data-testid="claude-plan-done"]')
      ?.querySelector<HTMLElement>(".b-actions button")
      ?.focus();
  }, [takeFocus]);
  return (
    <Note
      tone={confirmed ? undefined : "warn"}
      icon={confirmed ? <CheckIcon /> : undefined}
      testId="claude-plan-done"
    >
      <p role="status" ref={status}>
        {confirmed
          ? checked
            ? W.setToRun(name, move.plan)
            : W.elsewhere.setToRun(name)
          : move.applied === "no"
            ? W.notApplied(name)
            : W.unknownApplied(name)}
      </p>
      {/* Made unchecked (F-681): no plan is claimed. One grey sentence, what it costs behind its
          "i"; Message says how to try it. */}
      {confirmed && !checked && (
        <>
          <p className="b-hint">
            {W.elsewhere.signedWith} <InfoTip id={tipId} about={W.elsewhere.costsAbout} />
          </p>
          <InfoCard id={tipId}>{W.elsewhere.costs}</InfoCard>
        </>
      )}
      {confirmed && checked && tryIt && <p className="b-hint">{W.tryIt}</p>}
      {said !== null && <p>{said}</p>}
      {undoError !== null && <p role="alert">{undoError}</p>}
      <div className="b-actions">
        {confirmed && onMessage && (
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="sm"
            onClick={onMessage}
          >
            {W.message(name)}
          </button>
        )}
        <button
          type="button"
          className="button"
          data-size="sm"
          disabled={undoing || !shown}
          onClick={onUndo}
        >
          {W.undo}
        </button>
      </div>
    </Note>
  );
}
