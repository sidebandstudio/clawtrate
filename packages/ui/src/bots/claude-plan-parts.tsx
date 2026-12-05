// What "Use an existing sign-in" (ClaudePlan.tsx) and its offer where a person is stuck
// (ClaudePlanOffer.tsx) share (#1657): the host's check of Claude Code, the moves the host says
// stand on the gateway the page was opened on (Undo's only source), the card a confirmed move ends
// in, Sign in where Claude Code is signed out, and the links to Anthropic's own pages.

import type { ClaudeCodeCheck, ClaudeCodeMove, ClaudeCodeSignInEnd } from "@clawtrate/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { CheckIcon } from "../icons.tsx";
import { screenStamp, type ShownStamp } from "../stamp.ts";
import { Note } from "./parts.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

/** Anthropic's own pages for installing Claude Code and signing in to it. */
export const SETUP_PAGE = "https://code.claude.com/docs/en/setup";
export const SIGN_IN_PAGE = "https://code.claude.com/docs/en/authentication";

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function PlanLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="button"
      data-variant="quiet"
      data-size="sm"
      href={href}
      target="_blank"
      rel="noreferrer noopener"
    >
      {children}
    </a>
  );
}

/**
 * The host's check, asked as the page opens and again on Check again: each answer with the ask it
 * answers, so Check again shows the look until its own answer comes. `refresh` asks again and
 * keeps the last answer shown until the new one comes (after Sign in).
 */
export function useClaudeCodeCheck(): {
  check: ClaudeCodeCheck | null;
  again: () => void;
  refresh: () => void;
} {
  const bridge = useBridge();
  const [answer, setAnswer] = useState<{ asked: number; check: ClaudeCodeCheck } | null>(null);
  const [ask, setAsk] = useState({ asked: 0, quiet: false });
  const { asked } = ask;
  useEffect(() => {
    let current = true;
    bridge.invoke({ type: "checkClaudeCode" }).then(
      (check) => current && setAnswer({ asked, check }),
      () =>
        current && setAnswer({ asked, check: { status: "unknown", version: null, plan: null } }),
    );
    return () => {
      current = false;
    };
  }, [bridge, asked]);
  return {
    check: answer && (answer.asked === asked || ask.quiet) ? answer.check : null,
    again: () => setAsk((was) => ({ asked: was.asked + 1, quiet: false })),
    refresh: () => setAsk((was) => ({ asked: was.asked + 1, quiet: true })),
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
 * by the end itself. An answer for a press that Cancel, a later press or the card's going has left
 * behind changes nothing. A card that goes while its press waits cancels it.
 */
export function useClaudeCodeSignIn(
  openedOn: ShownStamp,
  check: ClaudeCodeCheck | null,
  refresh: () => void,
) {
  const bridge = useBridge();
  const [phase, setPhase] = useState<SignInPhase | "settling">("idle");
  const press = useRef(0);
  const waiting = useRef(false);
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
      if (waiting.current) {
        waiting.current = false;
        void sendCancel();
      }
    };
  }, [sendCancel]);
  // The check asked after the wait has answered: the card says what it found.
  const [settledOn, setSettledOn] = useState(check);
  if (check !== settledOn) {
    setSettledOn(check);
    if (phase === "settling") setPhase("idle");
  }
  const start = async () => {
    const id = ++press.current;
    waiting.current = true;
    setPhase("waiting");
    let end: ClaudeCodeSignInEnd | null;
    try {
      const stamp = await screenStamp(bridge, openedOn);
      end = await bridge.invoke({ type: "signInClaudeCode", stamp });
    } catch {
      end = null;
    }
    if (!live.current || press.current !== id) return;
    waiting.current = false;
    if (end === null || UNFINISHED.includes(end.ended)) setPhase("unfinished");
    else {
      // Shown waiting until the check after it answers, then what it found.
      setPhase("settling");
      refresh();
    }
  };
  const cancel = () => {
    press.current++;
    waiting.current = false;
    setPhase("unfinished");
    void sendCancel();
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

/**
 * Claude Code installed and signed out, with Sign in (the product desk's rule 10): the state and
 * Sign in; while it waits, the shimmering line and a quiet Cancel; not finished, why, with Sign in,
 * Check again and Claude Code's own page.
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
  const button = (
    <button type="button" className="button" data-size="sm" onClick={signIn.start}>
      {W.signIn}
    </button>
  );
  if (signIn.phase === "waiting")
    return (
      <Note icon={false} testId="claude-plan-status">
        <p>{W.offerSignedOut}</p>
        <p className="b-plan-wait" role="status" aria-busy="true" data-waiting="">
          {W.signInWaiting}
        </p>
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="sm"
            onClick={signIn.cancel}
          >
            {W.cancel}
          </button>
        </div>
      </Note>
    );
  if (signIn.phase === "unfinished")
    return (
      <Note icon={false} testId="claude-plan-status">
        <p role="status">{W.signInUnfinished}</p>
        <p className="b-hint">{W.signInUnfinishedHint}</p>
        <div className="b-actions">
          {button}
          <button type="button" className="button" data-size="sm" onClick={checkAgain}>
            {W.checkAgain}
          </button>
          {link}
        </div>
      </Note>
    );
  return (
    <Note icon={false} testId="claude-plan-status">
      <p>{W.offerSignedOut}</p>
      <p className="b-hint">{W.signInHint}</p>
      <div className="b-actions">{button}</div>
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
  said,
  undoError,
  undoing,
  onUndo,
  onMessage,
}: {
  name: string;
  move: ClaudeCodeMove;
  /** What an Undo answered while the host still lists the move (not put back): said above Undo. */
  said: string | null;
  undoError: string | null;
  undoing: boolean;
  onUndo: () => void;
  /** Opens the bot's own conversation; null where the conversations aren't shown. */
  onMessage: (() => void) | null;
}) {
  const confirmed = move.applied === "yes";
  return (
    <Note
      tone={confirmed ? undefined : "warn"}
      icon={confirmed ? <CheckIcon /> : undefined}
      testId="claude-plan-done"
    >
      <p role="status">
        {confirmed
          ? W.setToRun(name, move.plan)
          : move.applied === "no"
            ? W.notApplied(name)
            : W.unknownApplied(name)}
      </p>
      {confirmed && <p className="b-hint">{W.tryIt}</p>}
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
        <button type="button" className="button" data-size="sm" disabled={undoing} onClick={onUndo}>
          {W.undo}
        </button>
      </div>
    </Note>
  );
}
