// On the engine, a change a bot made with its Clawtrate tools to what Settings holds, in place in
// its task, drawn as its own rename is (`OwnRenameLine`): a bot moved to another agent,
// subscription or model, with Undo that names what it puts back; a named subscription it added,
// with Undo while it is unused; a subscription it signed in or whose models it read again, which
// has nothing to undo; a change to its own job, instructions or Ask before changes, with Undo; and
// a change to how hard it thinks, its fast mode turned off or one of its limits lowered, with
// Undo. The words are the shared ones (`engine-lines.ts`), the phone's too.
import {
  gatewayStamp,
  refusedRulesFull,
  refusedUndoUnfinished,
  type EngineLine,
  type LimitLowered,
  type TranscriptItem,
} from "@clawtrate/core";
import { useState } from "react";
import { runsComputer } from "../access.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { askingTurnedOffWords } from "../cards/stop-asking-words.ts";
import { allowedOn, availableMac } from "../format.ts";
import { aboutItsMac, macAsk } from "../needs-you/words.ts";
import { FIRST_RUN_WORDS } from "../setup/first-run-words.ts";
import {
  addedLineWords,
  limitLineWords,
  macViewOnlyLineWords,
  runSettingLineWords,
  runsOnLineWords,
  runsOnUndoWords,
  settingJobWords,
  settingLineWords,
  subscriptionLineWords,
} from "../engine-lines.ts";
import {
  addedLineShows,
  canChangeBots,
  levelGone,
  settingChangeShows,
  settingUndoRefusal,
  skillLineShows,
  UNDO,
  UNDO_REFUSED,
  undoRefusedWords,
  type LineUndo,
} from "./line-words.ts";
import { decidesThere, needsYes } from "./decides-itself.ts";
import { DecidesItselfConfirm } from "./DecidesItself.tsx";
import { SettingLinkButton } from "./SettingLink.tsx";
import { requestProvidersPage } from "./providers-page.ts";
import { botsOn, programNames } from "./runs-on-words.ts";

/**
 * A bot's move to another model. Undo is offered while the line isn't undone and this connection
 * may change bots; "Back to …" once the record says it is undone, on every device. A refusal is
 * said after the line, and Undo goes.
 */
export function RunsOnLine({
  line,
  bot,
}: {
  line: Extract<EngineLine, { kind: "runs-on-changed" }>;
  /** The task's bot. */
  bot: { id: string; name: string };
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const [pressed, setPressed] = useState<(LineUndo & { changeId: string }) | null>(null);
  const named = programNames(state.accounts.accounts);
  const shows = skillLineShows(
    line,
    pressed?.changeId === line.changeId ? pressed : null,
    canChangeBots(state.connection),
  );
  const [asking, setAsking] = useState(false);
  const to = line.from.agent;
  const moved = state.bots.find((each) => each.id === line.botId);
  const undo = (yes = false) => {
    const { changeId } = line;
    // One it can't have (`Bot.google`) is refused at once, with why: there is nothing to ask first.
    const held = moved?.google?.agents?.[to] !== undefined;
    if (!yes && !held && needsYes(state, moved, to)) return setAsking(true);
    setAsking(false);
    setPressed({ changeId, refused: null });
    bridge
      .invoke({
        type: "undoRunsOn",
        botId: line.botId,
        changeId,
        ...(yes && { withoutAsking: to }),
        stamp: gatewayStamp(state.connection),
      })
      .then(
        () => setPressed(null),
        (error: unknown) =>
          setPressed({
            changeId,
            refused: error instanceof Error ? error.message : String(error),
          }),
      );
  };
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label={`${line.bot}'s model`}
      data-testid="engine-line"
    >
      <p className="name-line-words" role="status">
        {runsOnLineWords(line, bot, shows.undoing, named)}
        {shows.refused !== null && <span>{` ${UNDO_REFUSED} ${shows.refused}`}</span>}
      </p>
      {shows.undo && (
        <div className="name-line-actions">
          <button type="button" className="button" data-size="sm" onClick={() => undo()}>
            <span>{runsOnUndoWords(line, named)}</span>
          </button>
        </div>
      )}
      {asking && (
        <DecidesItselfConfirm
          bot={moved?.name ?? line.bot}
          agent={to}
          subscription={named(to, line.from.subscription, "inside")}
          onChange={() => undo(true)}
          onCancel={() => setAsking(false)}
        />
      )}
    </section>
  );
}

/**
 * A named subscription a bot added (#4119). Undo, while this connection may change bots, removes
 * it, until Settings' list says it is signed in, a bot is on it or it is gone; once the record says
 * so, the line says it was removed, on every device. A refusal is said after the line, and Undo
 * goes. Beside it, Sign in opens the subscription's page in Settings and starts nothing itself.
 */
export function AddedLine({
  line,
  bot,
}: {
  line: Extract<EngineLine, { kind: "subscription-added" }>;
  bot: string;
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const [pressed, setPressed] = useState<(LineUndo & { addId: string }) | null>(null);
  const { accounts } = state;
  const account = accounts.accounts.find((each) => each.subscription === line.subscriptionId);
  const shows = addedLineShows(
    line,
    pressed?.addId === line.addId ? pressed : null,
    account,
    accounts.status === "ready",
    account === undefined ? 0 : botsOn(account, accounts.bindings).length,
    canChangeBots(state.connection),
    runsComputer(state.connection) &&
      state.engineAgents?.find((each) => each.agent === line.agent)?.canSignIn === true,
  );
  // With several people on the engine, its Undo is the original owner's alone.
  const undoes = shows.undo && state.connection.ownersAlone !== true;
  const undo = () => {
    const { addId } = line;
    setPressed({ addId, refused: null });
    bridge
      .invoke({ type: "undoSubscriptionAdd", addId, stamp: gatewayStamp(state.connection) })
      .then(
        () => setPressed(null),
        (error: unknown) =>
          setPressed({ addId, refused: error instanceof Error ? error.message : String(error) }),
      );
  };
  const named = programNames(accounts.accounts);
  const words = addedLineWords(line, bot, shows.undoing, named);
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label="Subscription"
      data-testid="engine-line"
    >
      <p className="name-line-words" role="status">
        {words}
        {shows.refused !== null && <span>{` ${UNDO_REFUSED} ${shows.refused}`}</span>}
      </p>
      {account &&
        !line.undone &&
        (account.homeChanged || (shows.refused !== null && !shows.signIn)) &&
        state.connection.gatewayId && (
          <SettingLinkButton
            link={{
              engine: state.connection.gatewayId,
              place: account.homeChanged ? "confirm-folder" : "subscription",
              id: line.subscriptionId,
            }}
          />
        )}
      {(undoes || shows.signIn) && (
        <div className="name-line-actions">
          {shows.signIn && (
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-label={`${FIRST_RUN_WORDS.signIn}: ${named(line.agent, line.name, "start", line.subscriptionId)}`}
              onClick={() => requestProvidersPage(account!.id)}
            >
              {FIRST_RUN_WORDS.signIn}
            </button>
          )}
          {undoes && (
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-label={`${UNDO}: ${words}`}
              onClick={undo}
            >
              {UNDO}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** A subscription signed in on the page a bot opened, or whose models it read again: nothing to undo. */
export function SubscriptionLine({
  line,
  bot,
}: {
  line: Extract<EngineLine, { kind: "subscription-checked" }>;
  bot: string;
}) {
  const named = programNames(useClawtrateState().accounts.accounts);
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label="Subscription"
      data-testid="engine-line"
    >
      <p className="name-line-words" role="status">
        {subscriptionLineWords(line, bot, named)}
      </p>
    </section>
  );
}

/**
 * A bot's change to its own settings from its chat (#4094): its job, with the new job in grey under
 * the line, its instructions, or Ask before changes; or how hard it thinks, or its fast mode turned
 * off (#3873), its daily run limit (#4319) or weekly limit (#4659) lowered, or itself on View
 * only of its Mac (#4657). Undo, while this connection may change bots, puts back what was there; once the
 * record says so, the line says what it did, on every device. A refusal is said after the line, and
 * Undo goes; it stays after a failure that may pass, and comes back once the limit changes, since an
 * older line's holds again when a newer one is undone. While the bot's model doesn't offer the level
 * Undo would set, Undo isn't there.
 */
export function SettingLine({
  line,
  bot,
  quotes = true,
}: {
  line:
    | Extract<EngineLine, { kind: "bot-setting-changed" | "run-setting-changed" | "mac-view-only" }>
    | LimitLowered;
  bot: string;
  /** Whether a new job's words are under the line. */
  quotes?: boolean;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  type Pressed = LineUndo & { changeId: string; limit?: number | null | undefined };
  const [pressed, setPressed] = useState<Pressed | null>(null);
  const held = state.bots.find((each) => each.id === line.botId);
  const limit =
    line.kind === "run-limit-lowered"
      ? held?.runsADay
      : line.kind === "week-limit-lowered"
        ? held?.weekLimit?.tokens
        : undefined;
  const stands =
    pressed?.changeId === line.changeId && (pressed.refused === null || pressed.limit === limit);
  const shows = skillLineShows(
    line,
    stands ? pressed : null,
    canChangeBots(state.connection) &&
      // Its access to the Mac: only who may change that may put it back.
      !(
        line.kind === "mac-view-only" &&
        (availableMac(state.connection) === undefined || !runsComputer(state.connection))
      ) &&
      !(line.kind === "run-setting-changed" && levelGone(line, state.accounts.bindings)),
  );
  const undo = () => {
    const { changeId } = line;
    setPressed({ changeId, refused: null });
    bridge
      .invoke({
        type:
          line.kind === "bot-setting-changed"
            ? "undoBotSetting"
            : line.kind === "mac-view-only"
              ? "undoMacLevel"
              : "undoRunSetting",
        botId: line.botId,
        changeId,
        stamp: gatewayStamp(state.connection),
      })
      .then(
        () => setPressed(null),
        (error: unknown) =>
          setPressed({
            changeId,
            refused: error instanceof Error ? error.message : String(error),
            again: refusedUndoUnfinished(error),
            limit,
          }),
      );
  };
  const words =
    line.kind === "run-setting-changed"
      ? runSettingLineWords(line, bot, shows.undoing)
      : line.kind === "bot-setting-changed"
        ? settingLineWords(line, bot, shows.undoing)
        : line.kind === "mac-view-only"
          ? macViewOnlyLineWords(line, bot, shows.undoing)
          : limitLineWords(line, bot, shows.undoing);
  const job =
    !quotes || line.kind !== "bot-setting-changed" || line.undone || shows.undoing
      ? null
      : settingJobWords(line);
  return (
    <section
      className="c-composer-note name-line engine-note made-line"
      data-tone="neutral"
      aria-label={`${bot}'s settings`}
      data-testid="engine-line"
    >
      <div className="name-line-words">
        <p role="status">
          {words}
          {shows.refused !== null && ` ${UNDO_REFUSED} ${shows.refused}`}
        </p>
        {job !== null && <p className="made-line-job">{job}</p>}
      </div>
      {shows.undo && (
        <div className="name-line-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`${UNDO}: ${words}`}
            onClick={undo}
          >
            {UNDO}
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * A bot's change to one of the person's settings (#3873): one line and one Undo for every such
 * setting, in the engine's own words, `text`, with the bot's Mac named as this device knows it. Undo, while this connection may change settings, puts
 * back what was there; once the record says so, the engine's words say it, on every device. A newer
 * change of the setting takes Undo away. A refusal is said after the line, and Undo goes, unless
 * pressing it again may work, as with a computer's name while its app isn't open.
 */
export function SettingChangeLine({
  change,
  text: said,
}: {
  change: NonNullable<TranscriptItem["settingChange"]>;
  text: string;
}) {
  const bridge = useBridge();
  const { connection, engineAgents } = useClawtrateState();
  const install =
    change.installAgent && engineAgents?.find((each) => each.agent === change.installAgent);
  const whole = aboutItsMac(change) ? macAsk(said, allowedOn(connection)) : said;
  // What a change still lacks to hold is on a line of its own (#5129).
  const [text = "", more] = whole.split("\n");
  type Pressed = LineUndo & {
    changeId: string;
    rules?: { engine: string; botId: string; target: number };
  };
  const [pressed, setPressed] = useState<Pressed | null>(null);
  const shows = settingChangeShows(
    change,
    pressed?.changeId === change.changeId ? pressed : null,
    connection,
  );
  const undo = () => {
    const { changeId, rulesBotId } = change;
    const stamp = gatewayStamp(connection);
    setPressed({ changeId, refused: null });
    bridge.invoke({ type: "undoSetting", changeId, stamp }).then(
      () => setPressed(null),
      (error: unknown) => {
        const refusal = settingUndoRefusal(error);
        const rules =
          change.setting === "asks-again" &&
          rulesBotId &&
          stamp.gatewayId &&
          refusedRulesFull(error) &&
          !refusal.whole
            ? { engine: stamp.gatewayId, botId: rulesBotId, target: stamp.target }
            : undefined;
        setPressed({ changeId, ...refusal, ...(rules && { rules, again: true }) });
      },
    );
  };
  const rules = pressed?.rules;
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label="Settings"
      data-testid="engine-line"
    >
      <p className="name-line-words" role="status">
        {text}
        {more !== undefined && <span className="name-line-more">{more}</span>}
        {shows.refused !== null && ` ${undoRefusedWords(shows.refused, pressed?.whole)}`}
        {shows.undo &&
          shows.refused !== null &&
          rules &&
          !connection.onlyReads &&
          rules.engine === connection.gatewayId &&
          rules.target === connection.target && (
            <>
              {" "}
              <SettingLinkButton
                link={{ engine: rules.engine, botId: rules.botId, part: "rules" }}
              />
            </>
          )}
      </p>
      {install && install.state !== "ready" && connection.gatewayId && (
        <SettingLinkButton
          link={{ engine: connection.gatewayId, place: "agent", id: install.agent }}
        />
      )}
      {shows.undo && (
        <div className="name-line-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`${UNDO}: ${text}`}
            onClick={undo}
          >
            {UNDO}
          </button>
        </div>
      )}
    </section>
  );
}

/** A person turned the bot's Ask before changes off, on the card it asked with (#4144): no Undo. */
export function AskingOffLine({
  line,
  bot,
}: {
  line: Extract<EngineLine, { kind: "asking-turned-off" }>;
  bot: string;
}) {
  const state = useClawtrateState();
  const { connection } = state;
  const current = canChangeBots(connection) && state.bots.find((each) => each.id === line.botId);
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label={`${bot}'s settings`}
      data-testid="engine-line"
    >
      <p className="name-line-words" role="status">
        {askingTurnedOffWords(line, bot, connection.scopes.includes("owner"))}
      </p>
      {current &&
        !decidesThere(state, current) &&
        !connection.onlyReads &&
        connection.gatewayId && (
          <div className="name-line-actions">
            <SettingLinkButton
              link={{ engine: connection.gatewayId, botId: current.id, part: "ask-first" }}
            />
          </div>
        )}
    </section>
  );
}
