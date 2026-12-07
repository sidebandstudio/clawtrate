// The person's Claude plan, offered where someone with no account that can answer is stuck
// (#1657), as the same choice as Settings → Accounts → "Your Claude plan" (ClaudePlan.tsx),
// in its words. In first-bot setup and New bot it is the bot's account: "Use this sign-in" chooses
// it and makes nothing, and the bot is made by the sheet's own Create, on the plan
// (`PlanMadeCard` then says what the host did). On the Connect page a message that couldn't run
// for want of an account leads to, it moves that bot. Undo comes only from what the host says
// stands. Where the host can't look (not the Mac app, or not a gateway proved on this Mac) nothing
// is offered. Not installed or signed in another way, it says in one sentence what the person
// does, in Claude Code itself, with a link to Claude Code's own page in their browser. Signed out,
// Sign in has the host start Claude Code's own sign-in, which opens its page in the browser; the
// card turns to found only by the check after it. Nothing of a sign-in is ever asked for or seen.
// Found, the plan is the page's first row. Not found, it is Claude's tile among the plans of the
// picker the offer wraps (first-bot setup's providers, New bot's Connect an account, a bot's
// Connect page), which opens this card (`claude-plan-tile.tsx`); nothing of it sits anywhere else.
// Where the host can't check (F-681: a gateway it can't prove is on this Mac), the tile shows all
// the same, and its card says what the app can't see and offers Use, unchecked.

import type {
  Bot,
  ClaudeCodeMove,
  ClaudeCodeShown,
  ClaudeCodeUndo,
  ClaudePlanName,
  ConnectionState,
} from "@clawtrate/core";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { WarnIcon } from "../icons.tsx";
import { screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { ProviderLogo } from "./logos/ProviderLogo.tsx";
import { Note } from "./parts.tsx";
import {
  errorText,
  MovedNote,
  PlanLink,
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
import { ClaudePlanInPicker } from "./claude-plan-tile.tsx";
import { CLAUDE_PLAN_WORDS as W } from "./claude-plan-words.ts";

export type ClaudePlanTarget =
  /** The account of a bot being made (first-bot setup, New bot): chosen here, made by Create. */
  /** Told the plan's name, if found, and what the card showed, which Create carries. */
  | { kind: "choose"; onChoose: (plan: ClaudePlanName | null, shown: ClaudeCodeShown) => void }
  /** A bot that exists, moved onto the plan (the Connect page under a message that couldn't run). */
  | { kind: "bot"; bot: Bot };

/**
 * Where the offer sits on its page. Found (Claude Code signed in to a plan), it comes first: its
 * row, then `whenFound`, then `before`. Otherwise `instead`, then `before`, with Claude's tile in
 * it when it is a picker. Before the host has said, and where it can't look, only `instead` and
 * `before`.
 */
type Placing = {
  /** What the page shows, found or not: the picker, where it is one. */
  before?: ReactNode;
  /** What the found row takes the place of ("No accounts yet"). */
  instead?: ReactNode;
  /** What follows the found row only (a quiet Connect an account). */
  whenFound?: ReactNode;
  /** Told whether the host found the plan: the page's other buttons turn quiet then. */
  onFound?: (found: boolean) => void;
};

type OfferProps = {
  target: ClaudePlanTarget;
  connection: ConnectionState;
  announce: (text: string) => void;
  /**
   * The bot's conversation's message field, from a bot's Connect page in the pane: Message on a
   * move made unchecked (F-681, the desk's ruling), where nothing on the card says how to try it.
   */
  onMessage?: (() => void) | null;
} & Placing;

/**
 * The offer, for one gateway and one bot: another gateway or another bot, and it starts again, the
 * picker it holds with it. A reconnect, or the host's target moving, keeps both: what the offer
 * sends carries the stamp it opened with, which the host holds to the gateway it has now.
 */
export function ClaudePlanOffer(props: OfferProps) {
  const { connection, target } = props;
  // Every connect clears the gateway's id until its identity read answers. The offer, and the
  // picker it holds, stay through that; only another gateway starts them again.
  const [gateway, setGateway] = useState(connection.gatewayId);
  if (connection.gatewayId !== null && connection.gatewayId !== gateway)
    setGateway(connection.gatewayId);
  const key = `${gateway}\n${target.kind === "bot" ? target.bot.id : ""}`;
  return <Offer key={key} {...props} />;
}

function Offer({
  target,
  connection,
  announce,
  before,
  instead,
  whenFound,
  onFound,
  onMessage = null,
}: OfferProps) {
  const bridge = useBridge();
  const checked = useClaudeCodeCheck(connection.hello);
  const { check, last, again: checkAgain } = checked;
  /** A press on this card moved the bot: its result takes focus once drawn. */
  const [pressed, setPressed] = useState(false);
  const [openedOn] = useState(() => shownStamp(connection));
  const signIn = useClaudeCodeSignIn(openedOn, checked);
  const setUp = useClaudeCodeSetUp(openedOn, checked);
  const { standing, ask, live } = useStandingMoves(openedOn);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [undone, setUndone] = useState<ClaudeCodeUndo | null>(null);
  const bot = target.kind === "bot" ? target.bot : null;
  // Undo only while the host says a move of its making stands for this bot.
  const move = bot ? (standing.findLast((each) => each.botId === bot.id) ?? null) : null;
  const found = check?.status === "plan";
  // Told before the page is painted, so what the page draws beside the found row is never seen
  // in its look from before.
  useLayoutEffect(() => onFound?.(found), [onFound, found]);
  const tipId = useId();
  // Focus follows a move on a bot's Connect page: to the working line, then to its result while
  // the person is still there.
  const workingRef = useRef<HTMLParagraphElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const focusResult = useRef(false);
  // Focus on a control of the card that goes (Sign in pressed, the plan found, Check again) comes
  // back to the card.
  useFocusStays(sectionRef);
  useEffect(() => {
    if (working) workingRef.current?.focus();
    else if (focusResult.current) {
      focusResult.current = false;
      sectionRef.current?.focus();
    }
  }, [working]);

  // Asked again by Check again around a picker: the tile's card stays, and says it is looking.
  if (!check && before !== undefined && last && last.status !== "unavailable")
    return placed(null, instead, before, {
      card: (
        <section
          className="b-plan-offer"
          data-plan-box=""
          data-testid="claude-plan-offer"
          aria-label={W.title}
          tabIndex={-1}
          ref={sectionRef}
        >
          {/* The line of the answer before, only while it is for this connection. */}
          {last.shown?.hello === connection.hello && (
            <p className="b-hint">{last.status === "elsewhere" ? W.elsewhere.line : W.entryLine}</p>
          )}
          <p className="b-lead" role="status" aria-busy="true" tabIndex={-1} data-plan-focus="">
            {W.checking}
          </p>
        </section>
      ),
    });
  // Where the host can't look, or before it has said, nothing is offered. The page's own part
  // (`before`) keeps one place whatever the check says, so a late answer never redraws it.
  if (!check || check.status === "unavailable") return placed(null, instead, before, null);

  const use = async () => {
    // The press carries the mode and the connection its card was shown on.
    const { shown } = check;
    if (!shown) return;
    if (target.kind === "choose") {
      target.onChoose(check.plan, shown);
      return;
    }
    setWorking(true);
    setFailed(null);
    setUndone(null);
    announce(W.pointing(target.bot.name));
    try {
      const stamp = await screenStamp(bridge, openedOn);
      await bridge.invoke({ type: "useClaudeCode", botId: target.bot.id, stamp, shown });
    } catch (error) {
      if (live.current) setFailed(errorText(error));
    }
    const found = await ask();
    if (!live.current) return;
    const now = found.findLast((each) => each.botId === target.bot.id);
    // The result card says it, once, in its own status line, and takes focus; else the card.
    setPressed(now !== undefined);
    focusResult.current = !now && document.activeElement === workingRef.current;
    setWorking(false);
  };

  const undo = async (standingMove: ClaudeCodeMove) => {
    if (!bot || !check.shown) return;
    const done = await undoMove(
      bridge,
      openedOn,
      standingMove,
      check.shown,
      setUndoing,
      setUndoError,
      live,
    );
    if (done) {
      setUndone(done);
      announce(W.undone(bot.name, done));
    }
    await ask();
  };

  const again = (
    <button type="button" className="button" data-size="sm" data-plan-focus="" onClick={checkAgain}>
      {W.checkAgain}
    </button>
  );
  /** A link to Claude Code's own page, said to open in the browser. */
  const link = (href: string, label: string) => <PlanLink href={href}>{label}</PlanLink>;

  let body: ReactNode;
  if (working && bot)
    body = (
      <p className="b-lead" role="status" aria-busy="true" tabIndex={-1} ref={workingRef}>
        {W.pointing(bot.name)}
      </p>
    );
  else if (move && bot)
    body = (
      <MovedNote
        name={bot.name}
        move={move}
        shown={check.shown ?? null}
        takeFocus={pressed}
        said={undone ? W.undone(bot.name, undone) : null}
        undoError={undoError}
        undoing={undoing}
        onUndo={() => void undo(move)}
        // Message takes the person to the chat (at phone width the pane covers it), checked here
        // or not; the button says what "Send a message to try it." said (the desk's ruling).
        onMessage={onMessage}
        tryIt={false}
      />
    );
  else if (undone && bot)
    body = (
      <Note testId="claude-plan-done">
        {/* Said once, by the page's announcer when Undo answered: not a second live region. */}
        <p>{W.undone(bot.name, undone)}</p>
      </Note>
    );
  else if (failed !== null)
    body = (
      <Note tone="warn" icon={<WarnIcon />} testId="claude-plan-done">
        <p role="alert">{failed}</p>
        <div className="b-actions">
          <button type="button" className="button" data-size="sm" onClick={() => setFailed(null)}>
            {W.back}
          </button>
        </div>
      </Note>
    );
  else if (check.status === "plan") {
    // Found first: one row, the plan's name, one grey line, the "i" with what changes, and Use.
    const admin = connection.canAdmin;
    body = (
      <>
        <ul className="b-choices" data-testid="claude-plan-status">
          <li>
            <div className="b-choice">
              <ProviderLogo logo="claude" name="Claude" />
              <span className="b-choice-text">
                <span className="b-choice-title">
                  {W.planChosen(check.plan)}
                  <InfoTip id={tipId} about={W.changesTitle} />
                </span>
                <span className="b-choice-sub b-wrap">{W.foundLine}</span>
              </span>
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-size="sm"
                data-plan-focus=""
                disabled={!admin}
                onClick={() => void use()}
              >
                {W.useFound}
              </button>
            </div>
          </li>
        </ul>
        <InfoCard id={tipId} block>
          <ul className="b-changes" data-testid="claude-plan-changes">
            {W.changes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </InfoCard>
        {!admin && <p className="b-hint">{W.needsAdmin}</p>}
      </>
    );
  } else if (check.status === "elsewhere")
    // Not checked: what the app can't see, and Use, the card's one filled button.
    body = (
      <>
        <Note icon={false} testId="claude-plan-status">
          <p>{W.elsewhere.card}</p>
          <p className="b-hint">{W.elsewhere.hint}</p>
          <div className="b-actions">
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-size="sm"
              data-plan-focus=""
              disabled={!connection.canAdmin}
              onClick={() => void use()}
            >
              {W.elsewhere.use}
            </button>
          </div>
        </Note>
        {!connection.canAdmin && <p className="b-hint">{W.needsAdmin}</p>}
      </>
    );
  else if (check.status === "signed-out")
    body = (
      <SignedOutNote
        signIn={signIn}
        checkAgain={checkAgain}
        link={link(SIGN_IN_PAGE, W.offerSignInLink)}
      />
    );
  else if (check.status === "not-found")
    body = (
      <NotFoundNote
        setUp={setUp}
        checkAgain={checkAgain}
        link={link(SETUP_PAGE, W.offerSetupLink)}
      />
    );
  else {
    // Another sign-in is a state, not a warning: the plain card, no icon.
    const [line, hint] =
      check.status === "other" ? [W.otherSignIn, W.offerOtherHint] : [W.unknown, null];
    body = (
      <Note
        tone={check.status === "unknown" ? "warn" : undefined}
        icon={check.status === "unknown" ? undefined : false}
        testId="claude-plan-status"
      >
        <p>{line}</p>
        {hint && <p className="b-hint">{hint}</p>}
        <div className="b-actions">
          {check.status === "unknown" ? null : link(SIGN_IN_PAGE, W.offerSignInLink)}
          {again}
        </div>
      </Note>
    );
  }

  if (found)
    return placed(
      <section
        className="b-plan-offer"
        data-placed="first"
        data-plan-box=""
        data-testid="claude-plan-offer"
        aria-label={W.title}
        tabIndex={-1}
        ref={sectionRef}
      >
        {body}
      </section>,
      whenFound,
      before,
      null,
    );
  // Not found: around a picker, Claude's tile, which opens this card; nowhere else.
  return placed(
    null,
    instead,
    before,
    before === undefined
      ? null
      : {
          card: (
            <section
              className="b-plan-offer"
              data-plan-box=""
              data-testid="claude-plan-offer"
              aria-label={W.title}
              tabIndex={-1}
              ref={sectionRef}
            >
              <p className="b-hint">
                {check.status === "elsewhere" ? W.elsewhere.line : W.entryLine}
              </p>
              {body}
            </section>
          ),
        },
  );
}

/**
 * The offer's page in three fixed places: the found offer, what goes with it or what it takes the
 * place of, and the page's own part; around them, what the picker's tile opens. The page's own part
 * is always third, so whatever the check answers, and whenever, it is never drawn anew.
 */
const placed = (
  top: ReactNode,
  beside: ReactNode,
  page: ReactNode,
  tile: { card: ReactNode } | null,
) => (
  <ClaudePlanInPicker.Provider value={tile}>
    {top}
    {beside}
    {page}
  </ClaudePlanInPicker.Provider>
);

/** Undo of a move the host lists: its answer, or null when it was refused (Undo then stays). */
async function undoMove(
  bridge: ReturnType<typeof useBridge>,
  openedOn: ShownStamp,
  move: ClaudeCodeMove,
  /** What the result card's own check shows now (F-681), which the host holds Undo to. */
  shown: ClaudeCodeShown,
  setUndoing: (undoing: boolean) => void,
  setUndoError: (error: string | null) => void,
  live: { current: boolean },
): Promise<ClaudeCodeUndo | null> {
  setUndoing(true);
  setUndoError(null);
  try {
    const stamp = await screenStamp(bridge, openedOn);
    return await bridge.invoke({ type: "undoClaudeCode", id: move.id, stamp, shown });
  } catch (error) {
    // The host keeps the move it couldn't put back, and so Undo stays.
    if (live.current) setUndoError(errorText(error));
    return null;
  } finally {
    if (live.current) setUndoing(false);
  }
}

/**
 * The bot New bot or first-bot setup made on the plan, for one gateway: the host's word on its
 * move (the desk's sentence, "Send a message to try it.", Message ‹Bot› and Undo, Undo only while
 * the host lists the move), or why it wasn't moved; after Undo, what the gateway's settings say it
 * runs on now.
 */
export function PlanMadeCard(props: {
  botId: string;
  name: string;
  /** The mode the plan was chosen in at Create (F-681): the checked words only for "local". */
  chosen: ClaudeCodeShown["mode"];
  /** Why the bot made whole wasn't moved, from the host; null when it was. */
  notMoved: string | null;
  connection: ConnectionState;
  announce: (text: string) => void;
  onMessage: () => void;
  /** After it is off the plan: the bot's Connect page, and Delete bot (with its own confirmation). */
  onConnect: () => void;
  onDelete: (() => void) | null;
}) {
  const key = `${props.connection.gatewayId}\n${props.connection.target}\n${props.botId}`;
  return <MadeCard key={key} {...props} />;
}

function MadeCard({
  botId,
  name,
  chosen,
  notMoved,
  connection,
  announce,
  onMessage,
  onConnect,
  onDelete,
}: Parameters<typeof PlanMadeCard>[0]) {
  const bridge = useBridge();
  const [openedOn] = useState(() => shownStamp(connection));
  const { standing, ask, live } = useStandingMoves(openedOn);
  // What the card's own check shows now (F-681): the mode its words are held to, and what Undo
  // carries. Asked again on a new handshake.
  const { check } = useClaudeCodeCheck(connection.hello);
  const shown = check?.shown ?? null;
  /** Chosen checked here, and the gateway still proven on this Mac: the plan's own words. */
  const checked = chosen === "local" && shown?.mode === "local";
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [undone, setUndone] = useState<ClaudeCodeUndo | null>(null);
  const move = standing.findLast((each) => each.botId === botId) ?? null;

  const undo = async (standingMove: ClaudeCodeMove) => {
    if (!shown) return;
    const done = await undoMove(
      bridge,
      openedOn,
      standingMove,
      shown,
      setUndoing,
      setUndoError,
      live,
    );
    if (done) {
      setUndone(done);
      announce(madeUndoneWords(name, done, checked));
    }
    await ask();
  };

  /** The app's own next steps for a bot made here that has no account that can answer. */
  const nextSteps = (
    <div className="b-actions">
      <button
        type="button"
        className="button"
        data-size="sm"
        data-variant="primary"
        onClick={onConnect}
      >
        {W.connectAccount}
      </button>
      {onDelete && (
        <button
          type="button"
          className="button"
          data-size="sm"
          data-tone="danger"
          onClick={onDelete}
        >
          {W.deleteBot}
        </button>
      )}
    </div>
  );

  if (move)
    return (
      <MovedNote
        name={name}
        move={move}
        shown={shown}
        // It follows Create or Finish, the press of the sheet it replaces.
        takeFocus
        said={undone ? madeUndoneWords(name, undone, checked) : null}
        undoError={undoError}
        undoing={undoing}
        onUndo={() => void undo(move)}
        onMessage={onMessage}
      />
    );
  if (undone)
    return (
      <Note testId="claude-plan-done">
        {/* Said once, by the sheet's announcer when Undo answered: not a second live region. */}
        <p>{madeUndoneWords(name, undone, checked)}</p>
        {/* Still routed through Claude Code by the gateway's default: no account is missing. */}
        {!undone.throughProgram && undone.kept.length === 0 && nextSteps}
      </Note>
    );
  // Made, then never moved onto the plan: it isn't on it, and has no account yet.
  if (notMoved !== null)
    return (
      <Note testId="claude-plan-done">
        <p role="status">{checked ? W.madeNotMoved(name) : W.elsewhere.madeNotMoved(name)}</p>
        {nextSteps}
      </Note>
    );
  return (
    <p className="b-lead" role="status" aria-busy="true">
      {W.pointing(name)}
    </p>
  );
}

/**
 * Undo of a bot made on the plan, said by what the gateway's settings resolve to now: off Claude
 * Code with no account yet; still through it by the gateway's default; or, when it didn't come
 * back whole, as for any bot.
 */
const madeUndoneWords = (name: string, undo: ClaudeCodeUndo, checked: boolean) =>
  undo.kept.length > 0 || !undo.restored
    ? W.undone(name, undo)
    : undo.throughProgram
      ? checked
        ? W.undoneMadeDefault(name)
        : W.elsewhere.undoneMadeDefault(name)
      : checked
        ? W.undoneMade(name)
        : W.elsewhere.undoneMade(name);
