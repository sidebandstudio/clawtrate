// Settings → Accounts → "Use an existing sign-in" (#1657): one bot on the person's Claude plan,
// through the Claude Code that is already on the Mac that runs their gateway. Clawtrate asks the
// host whether Claude Code is there and signed in (`checkClaudeCode`), says so in plain words, and
// on "Use this sign-in" has the host point the chosen bot at it (`useClaudeCode`); once the gateway
// has applied that, the host asks the bot for a first reply in a new task, and the page says done
// only once that task's one run has answered, on the same gateway (`replyCheckOf`). A move the
// gateway took keeps its Undo, whatever happens after; Undo names the host's own record of the move.
// No sign-in happens here: a person signs in through Claude Code itself.

import {
  gatewayBotHidden,
  replyCheckOf,
  type AccountsState,
  type Bot,
  type ClaudeCodeCheck,
  type ClaudeCodeMove,
  type ClaudeCodeUndo,
  type ConnectionState,
  type FirstReply,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CheckIcon, WarnIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { Note, Select } from "./parts.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

/** Anthropic's own pages for installing Claude Code and signing in to it. */
const SETUP_PAGE = "https://code.claude.com/docs/en/setup";
const SIGN_IN_PAGE = "https://code.claude.com/docs/en/authentication";

type Step =
  | { kind: "choose" }
  | { kind: "pointing"; bot: Bot }
  /** The gateway took the move: Undo stays, whatever else is said. */
  | { kind: "moved"; bot: Bot; move: ClaudeCodeMove; undoError: string | null }
  /** Nothing was moved. */
  | { kind: "failed"; message: string }
  | { kind: "undone"; bot: Bot; undo: ClaudeCodeUndo };

function Link({ href, children }: { href: string; children: ReactNode }) {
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
 * What is said of the first reply: asked, answered on the plan, answered without the gateway saying
 * how, answered by another runtime, not answered, or can't be told.
 */
const replyWords = (name: string, reply: FirstReply) =>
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

export function ClaudePlan({
  accounts,
  bots,
  connection,
  announce,
}: {
  accounts: AccountsState;
  bots: readonly Bot[];
  connection: ConnectionState;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  // Each answer with the ask it answers: Check again shows the look until its own answer comes.
  const [answer, setAnswer] = useState<{ asked: number; check: ClaudeCodeCheck } | null>(null);
  const [asked, setAsked] = useState(0);
  const check = answer?.asked === asked ? answer.check : null;
  const [chosen, setChosen] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [undoing, setUndoing] = useState(false);
  const [openedOn] = useState(() => accounts.readOn ?? shownStamp(connection));
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);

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

  const admin = connection.canAdmin;
  // The bots a person picks from: the gateway's own stays out by the same rule as every list (F-562).
  const pickable = bots.filter(
    (each) => !gatewayBotHidden(each, bots, state.showGatewayBot === true),
  );
  const bot = pickable.find((each) => each.id === chosen) ?? pickable[0] ?? null;
  // The first reply counts only from the task the host asked it in, on the gateway the page was
  // opened on: once another gateway (or none) is connected, it can't be said to be the one asked.
  const replyTask = step.kind === "moved" ? step.move.key : null;
  const sameGateway =
    state.connection.status === "connected" &&
    state.connection.gatewayId === openedOn.gatewayId &&
    state.connection.target === openedOn.target;
  const reply =
    replyTask === null
      ? null
      : sameGateway
        ? replyCheckOf(state.transcripts[replyTask], step.kind === "moved" ? step.move.runId : null)
        : "unclear";
  useEffect(() => {
    if (step.kind !== "moved" || reply === null || reply === "waiting") return;
    announce(replyWords(step.bot.name, reply));
  }, [announce, reply, step]);
  // The task the reply was asked in is let go when the page goes.
  useEffect(() => {
    if (replyTask === null) return;
    return () => void bridge.send({ type: "closeSession", key: replyTask }).catch(() => {});
  }, [bridge, replyTask]);

  const use = async () => {
    if (!bot) return;
    setStep({ kind: "pointing", bot });
    try {
      const stamp = await screenStamp(bridge, openedOn);
      const move = await bridge.invoke({ type: "useClaudeCode", botId: bot.id, stamp });
      if (live.current) setStep({ kind: "moved", bot, move, undoError: null });
    } catch (error) {
      if (live.current)
        setStep({
          kind: "failed",
          message: error instanceof Error ? error.message : String(error),
        });
    }
  };

  const undo = async () => {
    if (step.kind !== "moved") return;
    setUndoing(true);
    try {
      const stamp = await screenStamp(bridge, openedOn);
      const done = await bridge.invoke({ type: "undoClaudeCode", id: step.move.id, stamp });
      if (!live.current) return;
      setStep({ kind: "undone", bot: step.bot, undo: done });
      announce(W.undone(step.bot.name, done));
    } catch (error) {
      // The move stays, and so does its Undo.
      if (live.current)
        setStep({
          ...step,
          undoError: error instanceof Error ? error.message : String(error),
        });
    } finally {
      if (live.current) setUndoing(false);
    }
  };

  const again = (
    <button type="button" className="button" data-size="sm" onClick={() => setAsked((n) => n + 1)}>
      {W.checkAgain}
    </button>
  );

  const status = (): ReactNode => {
    if (!check)
      return (
        <p className="b-lead" role="status" aria-busy="true">
          {W.checking}
        </p>
      );
    switch (check.status) {
      case "plan":
        return (
          <Note icon={<CheckIcon />} testId="claude-plan-status">
            <p>{W.signedIn(check.plan)}</p>
          </Note>
        );
      case "not-found":
        return (
          <Note tone="warn" testId="claude-plan-status">
            <p>{W.notFound}</p>
            <p>{W.install}</p>
            <div className="b-actions">
              <Link href={SETUP_PAGE}>{W.setupLink}</Link>
              <Link href={SIGN_IN_PAGE}>{W.signInLink}</Link>
              {again}
            </div>
          </Note>
        );
      case "signed-out":
      case "other":
        return (
          <Note tone="warn" testId="claude-plan-status">
            <p>{check.status === "other" ? W.otherSignIn : W.signedOut}</p>
            <p>
              {W.signIn.split("claude auth login")[0]}
              <code>claude auth login</code>
              {W.signIn.split("claude auth login")[1]}
            </p>
            <div className="b-actions">
              <Link href={SIGN_IN_PAGE}>{W.signInLink}</Link>
              {again}
            </div>
          </Note>
        );
      case "unknown":
        return (
          <Note tone="warn" testId="claude-plan-status">
            <p>{W.unknown}</p>
            <div className="b-actions">{again}</div>
          </Note>
        );
      case "unavailable":
        return (
          <Note testId="claude-plan-status">
            <p>{W.unavailable}</p>
          </Note>
        );
    }
  };

  const after = (): ReactNode => {
    switch (step.kind) {
      case "pointing":
        return (
          <p className="b-lead" role="status" aria-busy="true">
            {W.pointing(step.bot.name)}
          </p>
        );
      case "moved": {
        const { move, bot } = step;
        const said =
          move.applied === "no"
            ? W.notApplied(bot.name)
            : move.applied === "unknown"
              ? W.unknownApplied(bot.name)
              : move.askError !== null
                ? W.notAsked(bot.name)
                : replyWords(bot.name, reply ?? "waiting");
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
              <p>{W.where(bot.name, reply !== "failed")}</p>
            )}
            {step.undoError !== null && <p role="alert">{step.undoError}</p>}
            <div className="b-actions">
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={undoing}
                onClick={() => void undo()}
              >
                {W.undo}
              </button>
            </div>
          </Note>
        );
      }
      case "undone":
        return (
          <Note testId="claude-plan-done">
            <p role="status">{W.undone(step.bot.name, step.undo)}</p>
          </Note>
        );
      case "failed":
        return (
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
      default:
        return null;
    }
  };

  return (
    <div data-testid="claude-plan">
      <p className="b-lead">{W.lead}</p>
      {status()}
      {check?.status === "plan" && step.kind === "choose" && (
        <>
          <h4 className="b-group">{W.changesTitle}</h4>
          <ul className="b-changes" data-testid="claude-plan-changes">
            {W.changes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {bot ? (
            <>
              <Select
                label={W.botLabel}
                value={bot.id}
                choices={pickable.map((each) => ({ value: each.id, label: each.name }))}
                onChoose={setChosen}
                disabled={!admin}
                testId="claude-plan-bot"
              />
              <div className="b-actions" style={{ marginTop: 14 }}>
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
          ) : (
            <p className="b-hint">{W.noBots}</p>
          )}
        </>
      )}
      {after()}
    </div>
  );
}
