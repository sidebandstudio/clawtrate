// What "Use an existing sign-in" (ClaudePlan.tsx) and its offer where a person is stuck
// (ClaudePlanOffer.tsx) share (#1657): the host's check of Claude Code, the moves the host says
// stand on the gateway the page was opened on (Undo's only source), the card a confirmed move ends
// in, Sign in where Claude Code is signed out, and the links to Anthropic's own pages.

import type { ClaudeCodeCheck, ClaudeCodeMove, ClaudeCodeSignInEnd } from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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
 * answers, so Check again shows the look until its own answer comes (`last` is the answer before
 * it). `refresh` asks again and keeps the last answer shown until the new one comes (after Sign
 * in); `drop` throws away the answer of the ask out now when it comes, and the last stays shown.
 */
export function useClaudeCodeCheck(): {
  check: ClaudeCodeCheck | null;
  last: ClaudeCodeCheck | null;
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
    if (!inside.current || (active && active !== document.body)) return;
    const at = box.current;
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
              : W.signInHint}
        </p>
      </div>
      <div className="b-actions">
        {phase === "waiting" ? (
          <button
            type="button"
            className="button"
            data-variant="pill"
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
            <button
              type="button"
              className="button"
              data-variant="pill"
              data-size="sm"
              onClick={checkAgain}
            >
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
