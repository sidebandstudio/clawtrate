// The person's Claude plan, offered where someone with no account that can answer is stuck
// (#1657): first-bot setup and New bot, which make the bot on the plan, and the Connect page a
// message that couldn't run for want of an account leads to, which moves that bot. It is the same
// choice as Settings → Accounts → "Use an existing sign-in" (ClaudePlan.tsx), in its words: the
// host checks Claude Code on this Mac and points the bot at it, and the page says what the host did;
// whether the bot then answers is for its own conversation. Undo comes from what the host says
// stands. Where the host can't look (not the Mac app, or not a gateway proved on this Mac) nothing
// is offered. Not installed, signed out or signed in another way, it says in one sentence what the
// person does, in Claude Code itself, with a link to Claude Code's own page in their browser.
// Nothing here signs in, and nothing of a sign-in is ever asked for.

import type {
  Bot,
  ClaudeCodeMade,
  ClaudeCodeMove,
  ClaudeCodeUndo,
  ConnectionState,
  GatewayStamp,
} from "@clawtrate/core";
import { useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { CheckIcon, WarnIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { Note } from "./parts.tsx";
import {
  errorText,
  MovedNote,
  PlanLink,
  SETUP_PAGE,
  SIGN_IN_PAGE,
  useClaudeCodeCheck,
  useStandingMoves,
} from "./claude-plan-parts.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

/** An Undo that put the settings back as the bot was made: the made bot's own sentence. */
const madeUndone = (undo: ClaudeCodeUndo) => undo.restored && undo.kept.length === 0;

export type ClaudePlanTarget =
  /** A new bot, made on the plan by `make` (first-bot setup, New bot); `onOpen` opens it. */
  | {
      kind: "make";
      name: string;
      make: (stamp: GatewayStamp) => Promise<ClaudeCodeMade>;
      onOpen: (botId: string) => void;
      /** After its Undo: the bot's Connect page, and Delete bot (with its own confirmation). */
      onConnect: (botId: string) => void;
      onDelete: ((botId: string) => void) | null;
    }
  /** A bot that exists, moved onto the plan (the Connect page under a message that couldn't run). */
  | { kind: "bot"; bot: Bot };

/** What the page itself says after an answer: never a move, which only the host keeps. */
type Said =
  | { kind: "working" }
  /** Nothing was made or moved. */
  | { kind: "failed"; message: string }
  /** Made, but not whole: New bot's own Finish takes it from here. */
  | { kind: "not-whole" }
  /** Made whole, then not moved after all (the plan gone, the page or the gateway left). */
  | { kind: "not-moved"; botId: string; message: string }
  | { kind: "undone"; id: string; botId: string; undo: ClaudeCodeUndo };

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
  const [said, setSaid] = useState<Said | null>(null);
  /** The bot this offer is for: the one it made, or the one it was opened on. */
  const [madeId, setMadeId] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [openedOn] = useState(() => shownStamp(connection));
  const { standing, ask, live } = useStandingMoves(openedOn);
  const name = target.kind === "make" ? target.name : target.bot.name;
  const botId = target.kind === "make" ? madeId : target.bot.id;
  // The move the host says stands for this bot, unless it is the one just undone.
  const move: ClaudeCodeMove | null =
    (botId !== null && standing.findLast((each) => each.botId === botId)) || null;
  const shown = move !== null && !(said?.kind === "undone" && said.id === move.id) ? move : null;

  // Where the host can't look, or before it has said, nothing is offered.
  if (!check || check.status === "unavailable") return null;

  const use = async () => {
    setSaid({ kind: "working" });
    setUndoError(null);
    announce(target.kind === "make" ? W.making(name) : W.pointing(name));
    let next: Said | null = null;
    let moved: string | null = target.kind === "bot" ? target.bot.id : null;
    try {
      const stamp = await screenStamp(bridge, openedOn);
      if (target.kind === "make") {
        const made = await target.make(stamp);
        moved = made.botId;
        if (live.current) setMadeId(made.botId);
        if (made.missing.length > 0) next = { kind: "not-whole" };
        else if (made.notMoved !== null)
          next = { kind: "not-moved", botId: made.botId, message: made.notMoved };
      } else await bridge.invoke({ type: "useClaudeCode", botId: target.bot.id, stamp });
    } catch (error) {
      next = { kind: "failed", message: errorText(error) };
    }
    const found = await ask();
    if (!live.current) return;
    setSaid(next);
    if (next?.kind === "not-whole") announce(W.notWhole(name));
    const now = found.findLast((each) => each.botId === moved);
    if (now?.applied === "yes") announce(W.setToRun(name, now.plan));
  };

  const undo = async (standingMove: ClaudeCodeMove) => {
    setUndoing(true);
    setUndoError(null);
    try {
      const stamp = await screenStamp(bridge, openedOn);
      const done = await bridge.invoke({ type: "undoClaudeCode", id: standingMove.id, stamp });
      if (!live.current) return;
      setSaid({ kind: "undone", id: standingMove.id, botId: standingMove.botId, undo: done });
      announce(
        target.kind === "make" && madeUndone(done) ? W.undoneMade(name) : W.undone(name, done),
      );
    } catch (error) {
      // The host keeps the move it couldn't put back, and so Undo stays.
      if (live.current) setUndoError(errorText(error));
    }
    await ask();
    if (live.current) setUndoing(false);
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
  /** The app's own next steps for a bot made here that has no account that can answer. */
  const nextSteps = (made: string) =>
    target.kind === "make" && (
      <div className="b-actions">
        <button
          type="button"
          className="button"
          data-size="sm"
          data-variant="primary"
          onClick={() => target.onConnect(made)}
        >
          {W.connectAccount}
        </button>
        {target.onDelete && (
          <button
            type="button"
            className="button"
            data-size="sm"
            data-tone="danger"
            onClick={() => target.onDelete?.(made)}
          >
            {W.deleteBot}
          </button>
        )}
      </div>
    );

  let body: ReactNode;
  if (said?.kind === "working")
    body = (
      <p className="b-lead" role="status" aria-busy="true">
        {target.kind === "make" ? W.making(name) : W.pointing(name)}
      </p>
    );
  else if (shown)
    body = (
      <MovedNote
        name={name}
        move={shown}
        undoError={undoError}
        undoing={undoing}
        onUndo={() => void undo(shown)}
        onMessage={target.kind === "make" ? () => target.onOpen(shown.botId) : null}
      />
    );
  else if (said?.kind === "not-whole")
    body = (
      <Note tone="warn" testId="claude-plan-done">
        <p role="status">{W.notWhole(name)}</p>
      </Note>
    );
  else if (said?.kind === "not-moved")
    body = (
      <Note tone="warn" icon={<WarnIcon />} testId="claude-plan-done">
        <p role="alert">{said.message}</p>
        {nextSteps(said.botId)}
      </Note>
    );
  else if (said?.kind === "undone" && target.kind === "make" && madeUndone(said.undo))
    // A bot made here never ran any other way: it is said to be off the plan with no account
    // yet, and the app's own next steps are offered. Undo itself removes nothing.
    body = (
      <Note testId="claude-plan-done">
        <p role="status">{W.undoneMade(name)}</p>
        {nextSteps(said.botId)}
      </Note>
    );
  else if (said?.kind === "undone")
    body = (
      <Note testId="claude-plan-done">
        <p role="status">{W.undone(name, said.undo)}</p>
      </Note>
    );
  else if (said?.kind === "failed")
    body = (
      <Note tone="warn" icon={<WarnIcon />} testId="claude-plan-done">
        <p role="alert">{said.message}</p>
        <div className="b-actions">
          <button type="button" className="button" data-size="sm" onClick={() => setSaid(null)}>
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
