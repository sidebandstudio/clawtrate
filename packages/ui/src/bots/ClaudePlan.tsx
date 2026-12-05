// Settings → Accounts → "Use an existing sign-in" (#1657): one bot on the person's Claude plan,
// through the Claude Code that is already on the Mac that runs their gateway. Clawtrate asks the
// host whether Claude Code is there and signed in (`checkClaudeCode`), says so in plain words, and
// on "Use this sign-in" has the host point the chosen bot at it (`useClaudeCode`). The page says
// what the host did, which it can know; whether the bot then answers is for its own conversation.
// The host keeps each move: on open and after every answer the page asks it which stand
// (`claudeCodeMoves`) and draws Undo from that alone, so leaving mid-move or a refused Undo loses
// nothing. No sign-in happens here: a person signs in through Claude Code itself.

import {
  gatewayBotHidden,
  type AccountsState,
  type Bot,
  type ClaudeCodeCheck,
  type ClaudeCodeMove,
  type ClaudeCodeUndo,
  type ConnectionState,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CheckIcon, WarnIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { Note, Select } from "./parts.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

/** Anthropic's own pages for installing Claude Code and signing in to it. */
const SETUP_PAGE = "https://code.claude.com/docs/en/setup";
const SIGN_IN_PAGE = "https://code.claude.com/docs/en/authentication";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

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

export function ClaudePlan({
  accounts,
  bots,
  connection,
  announce,
  onMessage,
}: {
  accounts: AccountsState;
  bots: readonly Bot[];
  connection: ConnectionState;
  announce: (text: string) => void;
  /** Opens a bot's own conversation; null where the conversations aren't shown. */
  onMessage: ((botId: string) => void) | null;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  // Each answer with the ask it answers: Check again shows the look until its own answer comes.
  const [answer, setAnswer] = useState<{ asked: number; check: ClaudeCodeCheck } | null>(null);
  const [asked, setAsked] = useState(0);
  const check = answer?.asked === asked ? answer.check : null;
  const [chosen, setChosen] = useState<string | null>(null);
  /** A move asked and not answered yet. */
  const [pointing, setPointing] = useState<Bot | null>(null);
  /** Why the last move wasn't made. */
  const [failure, setFailure] = useState<string | null>(null);
  /** The moves the host says stand on this gateway, the latest for each bot: Undo's only source. */
  const [standing, setStanding] = useState<readonly ClaudeCodeMove[]>([]);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<{ id: string; message: string } | null>(null);
  const [undone, setUndone] = useState<{ id: string; name: string; undo: ClaudeCodeUndo } | null>(
    null,
  );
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

  /** Asks the host which moves stand, on the gateway the page was opened on. */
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

  const admin = connection.canAdmin;
  // The bots a person picks from: the gateway's own stays out by the same rule as every list (F-562).
  const pickable = bots.filter(
    (each) => !gatewayBotHidden(each, bots, state.showGatewayBot === true),
  );
  const bot = pickable.find((each) => each.id === chosen) ?? pickable[0] ?? null;
  const nameOf = (botId: string) => bots.find((each) => each.id === botId)?.name ?? botId;
  // The latest move standing, unless it is the one just undone (then that is said instead).
  const latest = standing.at(-1) ?? null;
  const shown = latest !== null && latest.id !== undone?.id ? latest : null;

  const use = async () => {
    if (!bot) return;
    setPointing(bot);
    setFailure(null);
    setUndone(null);
    setUndoError(null);
    try {
      const stamp = await screenStamp(bridge, openedOn);
      await bridge.invoke({ type: "useClaudeCode", botId: bot.id, stamp });
    } catch (error) {
      if (live.current) setFailure(message(error));
    }
    const found = await ask();
    if (!live.current) return;
    setPointing(null);
    const move = found.findLast((each) => each.botId === bot.id);
    if (move?.applied === "yes") announce(W.setToRun(bot.name, move.plan));
  };

  const undo = async (move: ClaudeCodeMove) => {
    setUndoing(true);
    setUndoError(null);
    try {
      const stamp = await screenStamp(bridge, openedOn);
      const done = await bridge.invoke({ type: "undoClaudeCode", id: move.id, stamp });
      if (!live.current) return;
      setUndone({ id: move.id, name: nameOf(move.botId), undo: done });
      announce(W.undone(nameOf(move.botId), done));
    } catch (error) {
      // The host keeps the move it couldn't put back, and so Undo stays.
      if (live.current) setUndoError({ id: move.id, message: message(error) });
    }
    await ask();
    if (live.current) setUndoing(false);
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

  const moved = (move: ClaudeCodeMove): ReactNode => {
    const name = nameOf(move.botId);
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
        {undoError?.id === move.id && <p role="alert">{undoError.message}</p>}
        <div className="b-actions">
          {confirmed && onMessage && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="sm"
              onClick={() => onMessage(move.botId)}
            >
              {W.message(name)}
            </button>
          )}
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={undoing}
            onClick={() => void undo(move)}
          >
            {W.undo}
          </button>
        </div>
      </Note>
    );
  };

  const after = (): ReactNode => (
    <>
      {pointing && (
        <p className="b-lead" role="status" aria-busy="true">
          {W.pointing(pointing.name)}
        </p>
      )}
      {failure !== null && !pointing && (
        <Note tone="warn" icon={<WarnIcon />} testId="claude-plan-failed">
          <p role="alert">{failure}</p>
          <div className="b-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => setFailure(null)}
            >
              {W.back}
            </button>
          </div>
        </Note>
      )}
      {undone && !pointing && (
        <Note testId="claude-plan-done">
          <p role="status">{W.undone(undone.name, undone.undo)}</p>
        </Note>
      )}
      {shown && !pointing && moved(shown)}
    </>
  );

  return (
    <div data-testid="claude-plan">
      <p className="b-lead">{W.lead}</p>
      {status()}
      {check?.status === "plan" && !pointing && failure === null && !shown && (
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
