// Settings › Allowed without asking, on the engine: for every bot of the computer in use, what a
// person answered "Always allow" for, each with Remove, and the bots that never ask. What a bot's
// program kept in the bot's folder from before that list is read as the page opens.

import type { AllowedAction, Bot, BridgeCommand, KeptRules } from "@clawtrate/core";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { runsComputer } from "../access.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { homeInside } from "../computer-title.ts";
import { availableMac, machineName } from "../format.ts";
import { sameShown, screenStamp, shownStamp } from "../stamp.ts";
import { AllowedList, KeptList } from "./AllowedList.tsx";
import { useMacChange } from "./mac-change.ts";
import {
  ALLOWED_NONE,
  allowedDecides,
  allowedPageLead,
  allowedRemoved,
  mayNotAskAgain,
  hasAskRule,
  keptAlwaysLine,
  keptRuleRemoved,
  keptRulesLead,
  keptRulesRest,
  macRowTitle,
  neverAskWords,
} from "./rule-words.ts";
import { asksFirstNow, decidesThere, neverAsksNow } from "./decides-itself.ts";
import { requestBotSettings } from "./settings-request.ts";

type Change =
  | { type: "removeAllowedAction"; action: AllowedAction }
  | { type: "removeKeptRule"; index: number; hash: string }
  | { type: "setBotComputer"; on: false };

/** The agent whose kept entries can be listed: it has them in the bot's own folder. */
const LISTED_AGENT = "claude";

export function AllowedSection({
  bots,
  announce,
  onClose,
}: {
  bots: readonly Bot[];
  announce: (text: string) => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { connection, botHomes } = state;
  const [busy, setBusy] = useState(false);
  // A bot by its engine too: its id comes from its name, so another computer's bot can have the same.
  const { gatewayId, target, connectedAt } = connection;
  const here = useCallback((botId: string) => `${gatewayId} ${botId}`, [gatewayId]);
  const [error, setError] = useState<{ bot: string; text: string } | null>(null);
  const macChange = useMacChange(
    bots,
    availableMac(connection) ?? machineName(connection),
    announce,
  );

  // By bot: null where it can't be told what was kept, as on an engine from before.
  const [kept, setKept] = useState<Readonly<Record<string, KeptRules | null>>>({});
  /** Whether the app is still on the connection this was drawn on. */
  const stillHere = useCallback(
    () => sameShown({ gatewayId, target, connectedAt }, shownStamp(bridge.getState().connection)),
    [bridge, gatewayId, target, connectedAt],
  );
  /** Keeps what was asked on this connection, unless the app has gone to another since. */
  const keep = useCallback(
    (botId: string, found: KeptRules | null) => {
      if (stillHere()) setKept((all) => ({ ...all, [here(botId)]: found }));
    },
    [here, stillHere],
  );
  const mayRead = (bot: Bot) =>
    bot.keptAlways?.includes(LISTED_AGENT) === true &&
    connection.canManage &&
    bot.worksOn === undefined;
  const readKept = useCallback(
    (botId: string) =>
      bridge
        .invoke({ type: "listKeptRules", botId })
        .catch(() => null)
        .then((found) => keep(botId, found)),
    [bridge, keep],
  );
  const toRead = bots
    .filter(mayRead)
    .map((bot) => bot.id)
    .join("\n");
  // Again on each connection: one that dropped may have left a read unanswered.
  useEffect(() => {
    if (toRead !== "") for (const botId of toRead.split("\n")) void readKept(botId);
  }, [toRead, readKept]);

  // The Remove pressed last. Once its row has gone, and the keyboard with it, the keyboard goes to
  // the Remove that took its place, or to the section's heading when none is left.
  const page = useRef<HTMLDivElement>(null);
  const pressed = useRef<{ button: Element; at: number; refused?: true } | null>(null);
  const removes = () => [
    ...(page.current?.querySelectorAll<HTMLElement>("li button:not(:disabled)") ?? []),
  ];
  useEffect(() => {
    const was = pressed.current;
    if (!was) return;
    if (was.button.isConnected) {
      // Refused, and its row is still there: the keyboard is too.
      if (was.refused) pressed.current = null;
      return;
    }
    pressed.current = null;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const left = removes();
    (
      left[Math.min(was.at, left.length - 1)] ??
      document.querySelector<HTMLElement>("#b-section-title")
    )?.focus();
  });

  const remove = (bot: Bot, change: Change, said: string) => {
    // Not disabled meanwhile: that would take the keyboard off the row before it goes.
    if (busy) return;
    const at = removes().findIndex((each) => each === document.activeElement);
    pressed.current = at === -1 ? null : { button: removes()[at]!, at };
    setBusy(true);
    setError(null);
    macChange.clear();
    const shown = shownStamp(connection);
    screenStamp(bridge, shown)
      .then((stamp) => bridge.invoke({ ...change, botId: bot.id, stamp } satisfies BridgeCommand))
      .then(
        (left) => {
          if (change.type === "removeKeptRule") keep(bot.id, left as KeptRules | null);
          announce(said);
        },
        async (failure: unknown) => {
          // The line may say that the list is as the file is now: it is, by then. On another
          // connection it isn't asked: coming back reads it again.
          if (change.type === "removeKeptRule" && stillHere()) await readKept(bot.id);
          if (pressed.current) pressed.current.refused = true;
          if (change.type === "setBotComputer")
            return macChange.refused(bot, { canUseMac: false }, failure, shown, () =>
              announce(said),
            );
          setError({
            bot: here(bot.id),
            text: failure instanceof Error ? failure.message : String(failure),
          });
        },
      )
      .finally(() => setBusy(false));
  };

  const mac = availableMac(connection);
  const hasRows = (bot: Bot) => bot.allowed !== undefined || bot.canUseMac === true;
  /** What its program kept: the entries listed, and the agents that may have others. */
  const keptBy = (bot: Bot) => {
    const found = mayRead(bot) ? kept[here(bot.id)] : null;
    const others = (bot.keptAlways ?? []).filter(
      (agent) => agent !== LISTED_AGENT || found === null || found?.more === true,
    );
    return { found: found && found.rules.length > 0 ? found : undefined, others };
  };
  const errorOf = (bot: Bot) =>
    (error?.bot === here(bot.id) ? error.text : macChange.line(bot.id)) ?? undefined;
  // One whose Remove was refused stays for its error, also with nothing left to list.
  const listed = bots.filter((bot) => {
    const { found, others } = keptBy(bot);
    return hasRows(bot) || found !== undefined || others.length > 0 || errorOf(bot) !== undefined;
  });
  const home = botHomes?.find((each) => each.current);
  const waiting = bots.some((bot) => mayRead(bot) && kept[here(bot.id)] === undefined);
  // Several people on the engine: one shown only Macs they can't take away isn't told to remove one.
  const removable =
    (runsComputer(connection) && bots.some((bot) => bot.canUseMac === true)) ||
    bots.some((bot) => bot.allowed !== undefined && decidesThere(state, bot) === undefined);
  const free = bots.filter((bot) => neverAsksNow(state, bot));
  const isRuled = (bot: Bot) => hasAskRule(bot) && neverAsksNow(state, bot);
  // One with a rule to ask is named apart: it is never said not to ask.
  const lines = [free.filter((bot) => !isRuled(bot)), free.filter(isRuled)].filter(
    (each) => each.length > 0,
  );
  return (
    <div ref={page} className="b-allowed" data-testid="allowed-section">
      {listed.some(hasRows) && (
        <p className="b-lead">
          {allowedPageLead(home && homeInside(home), {
            kept: listed.some((bot) => keptBy(bot).found !== undefined),
            removes: removable,
            ruled: listed.some(
              (bot) =>
                (hasRows(bot) && isRuled(bot)) ||
                bot.allowed?.some((action) => mayNotAskAgain(action, bot.rules)),
            ),
          })}
        </p>
      )}
      {listed.length === 0 && !waiting && <p className="b-hint">{ALLOWED_NONE}</p>}
      {listed.map((bot) => {
        const { found, others } = keptBy(bot);
        const decides = decidesThere(state, bot);
        return (
          <Fragment key={bot.id}>
            <h4 className="b-group b-allowed-bot">
              <Avatar bot={bot} />
              <span>{bot.name}</span>
            </h4>
            {hasRows(bot) && (
              <AllowedList
                asks={bot.permissions !== "full" && decides === undefined}
                bot={bot}
                label={bot.name}
                from={bot.name}
                className="facts settings-card b-rules"
                testId={`allowed-${bot.id}`}
                off={!connection.canManage}
                onRemove={(action) =>
                  remove(
                    bot,
                    { type: "removeAllowedAction", action },
                    allowedRemoved(
                      bot.name,
                      bot.permissions !== "full",
                      decides,
                      hasAskRule(bot),
                      action,
                      bot.rules,
                    ),
                  )
                }
                mac={
                  bot.canUseMac === true
                    ? {
                        title: macRowTitle(mac ?? machineName(connection), bot.macLevel),
                        off: mac === undefined,
                        ...(runsComputer(connection) && {
                          onRemove: () =>
                            remove(bot, { type: "setBotComputer", on: false }, "Mac access off"),
                        }),
                      }
                    : undefined
                }
              />
            )}
            {decides !== undefined && bot.allowed !== undefined && (
              <p className="b-hint">{allowedDecides(decides)}</p>
            )}
            {errorOf(bot) !== undefined && (
              // What Mac access says is announced as it is.
              <p className="b-field-error" role={error?.bot === here(bot.id) ? "alert" : undefined}>
                {errorOf(bot)}
              </p>
            )}
            {found && (
              <>
                <p id={`kept-${bot.id}`} className="b-hint b-allowed-kept">
                  {keptRulesLead(LISTED_AGENT, bot.name)}
                </p>
                {asksFirstNow(state, bot) && <p className="b-hint">{keptRulesRest(bot.name)}</p>}
                <KeptList
                  rules={found.rules}
                  labelledBy={`kept-${bot.id}`}
                  from={bot.name}
                  onRemove={(index) =>
                    remove(
                      bot,
                      { type: "removeKeptRule", index, hash: found.hash },
                      keptRuleRemoved(bot.name),
                    )
                  }
                />
              </>
            )}
            {others.map((agent) => (
              <p key={agent} className="b-hint">
                {keptAlwaysLine(agent, bot.name)}
              </p>
            ))}
          </Fragment>
        );
      })}
      {lines.map((named) => {
        const ruled = named.some(isRuled);
        const words = neverAskWords(
          named.map((bot) => bot.name),
          ruled,
        );
        return (
          <p
            key={ruled ? "ruled" : "never"}
            className="b-hint b-allowed-never"
            data-testid={ruled ? "rule-asks" : "never-ask"}
          >
            {named.slice(0, words.named).map((bot, index) => (
              <Fragment key={bot.id}>
                {words.between[index]}
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    onClose();
                    requestBotSettings(bot.id, "rules");
                  }}
                >
                  {bot.name}
                </button>
              </Fragment>
            ))}
            {words.after}
          </p>
        );
      })}
    </div>
  );
}
