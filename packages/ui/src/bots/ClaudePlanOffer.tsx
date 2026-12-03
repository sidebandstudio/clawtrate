// The person's Claude plan, offered where someone with no account that can answer is stuck
// (#1657): first-bot setup and New bot, which make the bot on the plan, and the Connect page a
// message that couldn't run for want of an account leads to, which moves that bot. It is the same
// choice as Settings → Accounts → "Use an existing sign-in" (ClaudePlan.tsx), in its words: the
// host checks Claude Code on this Mac, the bot is pointed at it, and done is said only once the
// gateway says the Claude Code runtime answered the run the host asked in; Undo stays. Where the
// host can't look (not the Mac app, or not a gateway on this Mac) nothing is offered. Not installed,
// signed out or signed in another way, it says in one sentence what the person does, in Claude Code
// itself, with a link to Claude Code's own page in their browser. Nothing here signs in, and
// nothing of a sign-in is ever asked for.

import type {
  Bot,
  ClaudeCodeMade,
  ClaudeCodeMove,
  ClaudeCodeUndo,
  ConnectionState,
  GatewayStamp,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { CheckIcon, WarnIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { Note } from "./parts.tsx";
import {
  MovedNote,
  PlanLink,
  SETUP_PAGE,
  SIGN_IN_PAGE,
  useClaudeCodeCheck,
  useFirstReply,
  useUndo,
} from "./claude-plan-parts.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

export type ClaudePlanTarget =
  /** A new bot, made on the plan by `make` (first-bot setup, New bot); `onOpen` opens it. */
  | {
      kind: "make";
      name: string;
      make: (stamp: GatewayStamp) => Promise<ClaudeCodeMade>;
      onOpen: (botId: string, key: string | null) => void;
    }
  /** A bot that exists, moved onto the plan (the Connect page under a message that couldn't run). */
  | { kind: "bot"; bot: Bot };

type Step =
  | { kind: "choose" }
  | { kind: "working" }
  /** The gateway took the move: Undo stays, whatever else is said. */
  | { kind: "moved"; botId: string; move: ClaudeCodeMove; undoError: string | null }
  /** Made, but not whole: New bot's own Finish takes it from here. */
  | { kind: "not-whole" }
  /** Nothing was moved. */
  | { kind: "failed"; message: string }
  | { kind: "undone"; undo: ClaudeCodeUndo };

export function ClaudePlanOffer({
  target,
  connection,
  announce,
}: {
  target: ClaudePlanTarget;
  connection: ConnectionState;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const { check, again: checkAgain } = useClaudeCodeCheck();
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [openedOn] = useState(() => shownStamp(connection));
  const { undo: undoMove, undoing } = useUndo(openedOn);
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  const name = target.kind === "make" ? target.name : target.bot.name;
  const reply = useFirstReply(step.kind === "moved" ? step.move : null, openedOn, name, announce);

  // Where the host can't look, or before it has said, nothing is offered.
  if (!check || check.status === "unavailable") return null;

  const use = async () => {
    setStep({ kind: "working" });
    announce(target.kind === "make" ? W.making(name) : W.pointing(name));
    try {
      const stamp = await screenStamp(bridge, openedOn);
      if (target.kind === "make") {
        const made = await target.make(stamp);
        if (!live.current) return;
        if (made.move === null) {
          setStep({ kind: "not-whole" });
          announce(W.notWhole(name));
        } else setStep({ kind: "moved", botId: made.botId, move: made.move, undoError: null });
        return;
      }
      const move = await bridge.invoke({ type: "useClaudeCode", botId: target.bot.id, stamp });
      if (live.current) setStep({ kind: "moved", botId: target.bot.id, move, undoError: null });
    } catch (error) {
      if (live.current)
        setStep({
          kind: "failed",
          message: error instanceof Error ? error.message : String(error),
        });
    }
  };

  const undo = () => {
    if (step.kind !== "moved") return;
    void undoMove(
      step.move,
      (done) => {
        setStep({ kind: "undone", undo: done });
        announce(W.undone(name, done));
      },
      (message) => setStep({ ...step, undoError: message }),
    );
  };

  const again = (
    <button type="button" className="button" data-size="sm" onClick={checkAgain}>
      {W.checkAgain}
    </button>
  );
  /** A link to Claude Code's own page, said to open in the browser. */
  const link = (href: string, label: string) => (
    <>
      <PlanLink href={href}>{label}</PlanLink>
      <span className="b-hint">({W.offerWhere})</span>
    </>
  );

  let body: ReactNode;
  if (step.kind === "working")
    body = (
      <p className="b-lead" role="status" aria-busy="true">
        {target.kind === "make" ? W.making(name) : W.pointing(name)}
      </p>
    );
  else if (step.kind === "moved")
    body = (
      <MovedNote
        name={name}
        move={step.move}
        reply={reply}
        undoError={step.undoError}
        undoing={undoing}
        onUndo={undo}
        actions={
          target.kind === "make" ? (
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant={reply === "replied" ? "primary" : undefined}
              onClick={() => target.onOpen(step.botId, step.move.key)}
            >
              {W.open(name)}
            </button>
          ) : null
        }
      />
    );
  else if (step.kind === "not-whole")
    body = (
      <Note tone="warn" testId="claude-plan-done">
        <p role="status">{W.notWhole(name)}</p>
      </Note>
    );
  else if (step.kind === "undone")
    body = (
      <Note testId="claude-plan-done">
        <p role="status">{W.undone(name, step.undo)}</p>
      </Note>
    );
  else if (step.kind === "failed")
    body = (
      <Note tone="warn" icon={<WarnIcon />} testId="claude-plan-done">
        <p role="alert">{step.message}</p>
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => setStep({ kind: "choose" })}
          >
            {W.back}
          </button>
        </div>
      </Note>
    );
  else if (check.status === "plan") {
    const admin = connection.canAdmin;
    body = (
      <>
        <Note icon={<CheckIcon />} testId="claude-plan-status">
          <p>{W.signedIn(check.plan)}</p>
        </Note>
        <ul className="b-changes" data-testid="claude-plan-changes">
          {W.changes.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <div className="b-actions">
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={!admin}
            onClick={() => void use()}
          >
            {W.use}
          </button>
        </div>
        {!admin && <p className="b-hint">{W.needsAdmin}</p>}
      </>
    );
  } else
    body = (
      <Note tone="warn" testId="claude-plan-status">
        <p>
          {check.status === "not-found"
            ? W.offerNotFound
            : check.status === "signed-out"
              ? W.offerSignedOut
              : check.status === "other"
                ? W.offerOther
                : W.unknown}
        </p>
        <div className="b-actions">
          {check.status === "not-found"
            ? link(SETUP_PAGE, W.offerSetupLink)
            : check.status === "unknown"
              ? null
              : link(SIGN_IN_PAGE, W.offerSignInLink)}
          {again}
        </div>
      </Note>
    );

  return (
    <section className="b-plan-offer" data-testid="claude-plan-offer" aria-label={W.title}>
      <h4 className="b-group">{W.title}</h4>
      <p className="b-hint">{W.entryLine}</p>
      {body}
    </section>
  );
}
