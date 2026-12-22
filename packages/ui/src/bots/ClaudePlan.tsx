// Settings → Accounts → "Your Claude plan" (#1657): one bot on the person's Claude plan,
// through the Claude Code that is already on the Mac that runs their gateway. Clawtrate asks the
// host whether Claude Code is there and signed in (`checkClaudeCode`), says so in plain words, and
// on "Use this sign-in" has the host point the chosen bot at it (`useClaudeCode`). The page says
// what the host did, which it can know; whether the bot then answers is for its own conversation.
// The host keeps each move: on open and after every answer the page asks it which stand
// (`claudeCodeMoves`) and draws Undo from that alone, so leaving mid-move or a refused Undo loses
// nothing. Where Claude Code is signed out, Sign in has the host start Claude Code's own sign-in,
// which opens its page in the browser; the page turns to found only by the check after it. Where
// the host can't check (F-681: a gateway it can't prove is on this Mac), the page says so and Use
// moves the chosen bot all the same, with words that claim no plan.

import {
  gatewayBotHidden,
  type AccountsState,
  type Bot,
  type ClaudeCodeMove,
  type ClaudeCodeUndo,
  type ConnectionState,
} from "@clawtrate/core";
import { useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CheckIcon, WarnIcon } from "../icons.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import { Note, Select } from "./parts.tsx";
import {
  errorText,
  MovedNote,
  PlanLink as Link,
  SETUP_PAGE,
  SIGN_IN_PAGE,
  SignedOutNote,
  useClaudeCodeCheck,
  useClaudeCodeSetUp,
  useClaudeCodeSignIn,
  NotFoundNote,
  useFocusStays,
  useStandingMoves,
} from "./claude-plan-parts.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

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
  const checked = useClaudeCodeCheck(connection.hello);
  const { check, again: checkAgain } = checked;
  const [chosen, setChosen] = useState<string | null>(null);
  /** The bot this page's own press moved: its result takes focus once drawn. */
  const [pressedFor, setPressedFor] = useState<string | null>(null);
  /** A move asked and not answered yet. */
  const [pointing, setPointing] = useState<Bot | null>(null);
  /** Why the last move wasn't made. */
  const [failure, setFailure] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<{ id: string; message: string } | null>(null);
  const [undone, setUndone] = useState<{ id: string; name: string; undo: ClaudeCodeUndo } | null>(
    null,
  );
  const [openedOn] = useState(() => accounts.readOn ?? shownStamp(connection));
  /** The moves the host says stand on this gateway, the latest for each bot: Undo's only source. */
  const { standing, ask, live } = useStandingMoves(openedOn);
  const signIn = useClaudeCodeSignIn(openedOn, checked);
  const setUp = useClaudeCodeSetUp(openedOn, checked);
  // Focus on a control of the page that goes (Sign in pressed, the plan found, Check again) comes
  // back to the page's own status or its action.
  const box = useRef<HTMLDivElement>(null);
  useFocusStays(box);

  const admin = connection.canManage;
  // The bots a person picks from: the gateway's own stays out by the same rule as every list (F-562).
  const pickable = bots.filter(
    (each) => !gatewayBotHidden(each, bots, state.showGatewayBot === true),
  );
  const bot = pickable.find((each) => each.id === chosen) ?? pickable[0] ?? null;
  const nameOf = (botId: string) => bots.find((each) => each.id === botId)?.name ?? botId;
  // The latest move the host says stands: Undo is drawn from that alone, also after an Undo
  // that didn't put it back.
  const shown = standing.at(-1) ?? null;
  const elsewhere = check?.status === "elsewhere";

  const use = async () => {
    // The press carries the mode and the connection its card was shown on.
    const shown = check?.shown;
    if (!bot || !shown) return;
    setPointing(bot);
    setPressedFor(bot.id);
    setFailure(null);
    setUndone(null);
    setUndoError(null);
    try {
      const stamp = await screenStamp(bridge, openedOn);
      await bridge.invoke({ type: "useClaudeCode", botId: bot.id, stamp, shown });
    } catch (error) {
      if (live.current) setFailure(errorText(error));
    }
    await ask();
    // The result card says it, once, in its own status line; focus goes to its first control.
    if (live.current) setPointing(null);
  };

  const undo = async (move: ClaudeCodeMove) => {
    // Held to what the card shows now (F-681): no answer, nothing to carry.
    const cardShown = check?.shown;
    if (!cardShown) return;
    setUndoing(true);
    setUndoError(null);
    try {
      const stamp = await screenStamp(bridge, openedOn);
      const done = await bridge.invoke({
        type: "undoClaudeCode",
        id: move.id,
        stamp,
        shown: cardShown,
      });
      if (!live.current) return;
      setUndone({ id: move.id, name: nameOf(move.botId), undo: done });
      announce(W.undone(nameOf(move.botId), done));
    } catch (error) {
      // The host keeps the move it couldn't put back, and so Undo stays.
      if (live.current) setUndoError({ id: move.id, message: errorText(error) });
    }
    await ask();
    if (live.current) setUndoing(false);
  };

  /** Whether the bot and Use are offered: nothing asked, failed or standing. */
  const choosing = !pointing && failure === null && !shown;
  const useLabel = elsewhere ? W.elsewhere.use : W.use;
  /** Use: small inside a card, as the card's other buttons are. */
  const theUseButton = (small = false) => (
    <button
      type="button"
      className="button"
      data-variant="primary"
      data-size={small ? "sm" : undefined}
      data-plan-focus=""
      disabled={!admin}
      onClick={() => void use()}
    >
      {useLabel}
    </button>
  );

  const again = (
    <button type="button" className="button" data-size="sm" data-plan-focus="" onClick={checkAgain}>
      {W.checkAgain}
    </button>
  );

  const status = (): ReactNode => {
    if (!check)
      return (
        <p className="b-lead" role="status" aria-busy="true" tabIndex={-1} data-plan-focus="">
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
      // Signed out: Sign in, as where a person is stuck (the product desk's words, rule 10).
      case "signed-out":
        return (
          <SignedOutNote
            signIn={signIn}
            checkAgain={checkAgain}
            link={<Link href={SIGN_IN_PAGE}>{W.offerSignInLink}</Link>}
          />
        );
      case "not-found":
        return (
          <NotFoundNote
            setUp={setUp}
            checkAgain={checkAgain}
            link={<Link href={SETUP_PAGE}>{W.offerSetupLink}</Link>}
          />
        );
      // Another sign-in is a state, not a warning: the state first, then in grey what to do, as
      // where a person is stuck (the product desk's words, rule 9). Words only, no button.
      case "other":
        return (
          <Note icon={false} testId="claude-plan-status">
            <p>{W.otherSignIn}</p>
            <p className="b-hint">{W.offerOtherHint}</p>
            <div className="b-actions">
              <Link href={SIGN_IN_PAGE}>{W.offerSignInLink}</Link>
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
      // A gateway the host can't prove is on this Mac: what the app can't see, said plainly, and
      // inside the card the bot's row and Use (the desk's ruling: Settings' row with a menu).
      case "elsewhere":
        return (
          <Note icon={false} testId="claude-plan-status">
            <p>{W.elsewhere.card}</p>
            <p className="b-hint">{W.elsewhere.hint}</p>
            {choosing &&
              (bot ? (
                <>
                  <div className="settings-card-row b-plan-bot-row">
                    <span className="settings-card-text">
                      <span className="settings-card-title">{W.botLabel}</span>
                    </span>
                    <Select
                      label={W.botLabel}
                      labelShown={false}
                      value={bot.id}
                      choices={pickable.map((each) => ({ value: each.id, label: each.name }))}
                      onChoose={setChosen}
                      disabled={!admin}
                      testId="claude-plan-bot"
                    />
                  </div>
                  <div className="b-actions">{theUseButton(true)}</div>
                  {!admin && <p className="b-hint">{W.needsAdmin}</p>}
                </>
              ) : (
                <p className="b-hint">{W.noBots}</p>
              ))}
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

  const moved = (move: ClaudeCodeMove): ReactNode => (
    <MovedNote
      name={nameOf(move.botId)}
      move={move}
      shown={check?.shown ?? null}
      takeFocus={pressedFor === move.botId}
      said={undone?.id === move.id ? W.undone(undone.name, undone.undo) : null}
      undoError={undoError?.id === move.id ? undoError.message : null}
      undoing={undoing}
      onUndo={() => void undo(move)}
      onMessage={onMessage && (() => onMessage(move.botId))}
    />
  );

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
      {undone && !pointing && undone.id !== shown?.id && (
        <Note testId="claude-plan-done">
          {/* Said once, by the page's announcer when Undo answered: not a second live region. */}
          <p>{W.undone(undone.name, undone.undo)}</p>
        </Note>
      )}
      {shown && !pointing && moved(shown)}
    </>
  );

  return (
    <div className="b-plan-page" data-testid="claude-plan" data-plan-box="" ref={box}>
      {/* Before the host has answered, nothing names this Mac, a plan or a check (the desk's words). */}
      {check && <p className="b-lead">{elsewhere ? W.elsewhere.line : W.lead}</p>}
      {/* Elsewhere, the card after Use takes the first card's place, as in the dialog and the pane. */}
      {!(elsewhere && (pointing || shown)) && status()}
      {check?.status === "plan" && choosing && (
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
                {theUseButton()}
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
