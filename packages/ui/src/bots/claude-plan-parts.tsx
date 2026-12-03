// What "Use an existing sign-in" (ClaudePlan.tsx) and its offer where a person is stuck
// (ClaudePlanOffer.tsx) share (#1657): the host's check of Claude Code, the first reply as
// `replyCheckOf` reads it on the gateway the page was opened on, the note a move ends in with its
// Undo, and the links to Anthropic's own pages.

import {
  replyCheckOf,
  type ClaudeCodeCheck,
  type ClaudeCodeMove,
  type ClaudeCodeUndo,
  type FirstReply,
  type GatewayStamp,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CheckIcon } from "../icons.tsx";
import { screenStamp } from "../stamp.ts";
import { Note } from "./parts.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

/** Anthropic's own pages for installing Claude Code and signing in to it. */
export const SETUP_PAGE = "https://code.claude.com/docs/en/setup";
export const SIGN_IN_PAGE = "https://code.claude.com/docs/en/authentication";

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

export type Reply = FirstReply;

/**
 * What is said of the first reply: asked, answered on the plan, answered without the gateway saying
 * how, answered by another runtime, not answered, or can't be told.
 */
export const replyWords = (name: string, reply: Reply) =>
  reply === "replied"
    ? W.replied(name)
    : reply === "unconfirmed"
      ? W.unconfirmed(name)
      : reply === "other"
        ? W.otherRuntime(name)
        : reply === "failed"
          ? W.noReply(name)
          : reply === "unclear"
            ? W.unclear(name)
            : W.asking(name);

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
 * The first reply in the task the host asked it in, counted only on the gateway the page was
 * opened on: once another gateway (or none) is connected, it can't be said to be the one asked.
 * Said aloud as it changes; the task is let go when the page goes.
 */
export function useFirstReply(
  move: ClaudeCodeMove | null,
  openedOn: GatewayStamp,
  name: string,
  announce: (text: string) => void,
): Reply | null {
  const bridge = useBridge();
  const state = useClawtrateState();
  const replyTask = move?.key ?? null;
  const sameGateway =
    state.connection.status === "connected" &&
    state.connection.gatewayId === openedOn.gatewayId &&
    state.connection.target === openedOn.target;
  const reply =
    replyTask === null
      ? null
      : sameGateway
        ? replyCheckOf(state.transcripts[replyTask], move?.runId ?? null)
        : "unclear";
  useEffect(() => {
    if (reply === null || reply === "waiting") return;
    announce(replyWords(name, reply));
  }, [announce, reply, name]);
  useEffect(() => {
    if (replyTask === null) return;
    return () => void bridge.send({ type: "closeSession", key: replyTask }).catch(() => {});
  }, [bridge, replyTask]);
  return reply;
}

/** Undo of a move, by the host's id for it, on the gateway the page was opened on. */
export function useUndo(openedOn: Parameters<typeof screenStamp>[1]) {
  const bridge = useBridge();
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  const [undoing, setUndoing] = useState(false);
  const undo = async (
    move: ClaudeCodeMove,
    done: (undo: ClaudeCodeUndo) => void,
    failed: (message: string) => void,
  ) => {
    setUndoing(true);
    try {
      const stamp = await screenStamp(bridge, openedOn);
      const undone = await bridge.invoke({ type: "undoClaudeCode", id: move.id, stamp });
      if (live.current) done(undone);
    } catch (error) {
      // The move stays, and so does its Undo.
      if (live.current) failed(error instanceof Error ? error.message : String(error));
    } finally {
      if (live.current) setUndoing(false);
    }
  };
  return { undo, undoing };
}

/**
 * Where a move ends: whether it applied, the first reply as it stands, why it couldn't be asked,
 * and Undo, which stays whatever is said. `actions` go beside Undo.
 */
export function MovedNote({
  name,
  move,
  reply,
  undoError,
  undoing,
  onUndo,
  actions,
}: {
  name: string;
  move: ClaudeCodeMove;
  reply: Reply | null;
  undoError: string | null;
  undoing: boolean;
  onUndo: () => void;
  actions?: ReactNode;
}) {
  const said =
    move.applied === "no"
      ? W.notApplied(name)
      : move.applied === "unknown"
        ? W.unknownApplied(name)
        : move.askError !== null
          ? W.notAsked(name)
          : replyWords(name, reply ?? "waiting");
  const good = reply === "replied";
  const warn =
    move.applied !== "yes" ||
    move.askError !== null ||
    (reply !== null && reply !== "waiting" && reply !== "replied");
  return (
    <Note
      tone={warn ? "warn" : undefined}
      icon={good ? <CheckIcon /> : undefined}
      testId="claude-plan-done"
    >
      <p role="status">{said}</p>
      {move.askError !== null && <p>{move.askError}</p>}
      {reply !== null && reply !== "waiting" && reply !== "unclear" && (
        <p>{W.where(name, reply !== "failed")}</p>
      )}
      {undoError !== null && <p role="alert">{undoError}</p>}
      <div className="b-actions">
        {actions}
        <button type="button" className="button" data-size="sm" disabled={undoing} onClick={onUndo}>
          {W.undo}
        </button>
      </div>
    </Note>
  );
}
