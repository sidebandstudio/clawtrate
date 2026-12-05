// What "Use an existing sign-in" (ClaudePlan.tsx) and its offer where a person is stuck
// (ClaudePlanOffer.tsx) share (#1657): the host's check of Claude Code, the moves the host says
// stand on the gateway the page was opened on (Undo's only source), the card a confirmed move ends
// in, and the links to Anthropic's own pages.

import type { ClaudeCodeCheck, ClaudeCodeMove } from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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
 * answers, so Check again shows the look until its own answer comes.
 */
export function useClaudeCodeCheck(): { check: ClaudeCodeCheck | null; again: () => void } {
  const bridge = useBridge();
  const [answer, setAnswer] = useState<{ asked: number; check: ClaudeCodeCheck } | null>(null);
  const [asked, setAsked] = useState(0);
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
    check: answer?.asked === asked ? answer.check : null,
    again: () => setAsked((n) => n + 1),
  };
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
