// Settings › Allowed without asking, on the engine: for every bot of the computer in use, what a
// person answered "Always allow" for, each with Remove, and the bots that never ask.

import type { AllowedAction, Bot, BridgeCommand } from "@clawtrate/core";
import { Fragment, useEffect, useRef, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { availableMac, machineName } from "../format.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { AllowedList } from "./AllowedList.tsx";
import {
  ALLOWED_NONE,
  allowedPageLead,
  allowedRemoved,
  keptAlwaysLine,
  macRowTitle,
  neverAskWords,
} from "./rule-words.ts";
import { requestBotSettings } from "./settings-request.ts";

type Change =
  | { type: "removeAllowedAction"; action: AllowedAction }
  | { type: "setBotComputer"; on: false };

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
  const { connection, botHomes } = useClawtrateState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ botId: string; text: string } | null>(null);

  // The Remove pressed last. Once its row has gone, and the keyboard with it, the keyboard goes to
  // the Remove that took its place, or to the section's heading when none is left.
  const page = useRef<HTMLDivElement>(null);
  const pressed = useRef<{ button: Element; at: number } | null>(null);
  const removes = () => [
    ...(page.current?.querySelectorAll<HTMLElement>("li button:not(:disabled)") ?? []),
  ];
  useEffect(() => {
    const was = pressed.current;
    if (!was || was.button.isConnected) return;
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
    screenStamp(bridge, shownStamp(connection))
      .then((stamp) => bridge.invoke({ ...change, botId: bot.id, stamp } satisfies BridgeCommand))
      .then(
        () => announce(said),
        (failure: unknown) => {
          pressed.current = null;
          setError({
            botId: bot.id,
            text:
              change.type === "setBotComputer"
                ? "Couldn't change Mac access."
                : failure instanceof Error
                  ? failure.message
                  : String(failure),
          });
        },
      )
      .finally(() => setBusy(false));
  };

  const mac = availableMac(connection);
  const hasRows = (bot: Bot) => bot.allowed !== undefined || bot.canUseMac === true;
  const listed = bots.filter((bot) => hasRows(bot) || bot.keptAlways !== undefined);
  const free = bots.filter((bot) => bot.permissions === "full");
  const never = neverAskWords(free.map((bot) => bot.name));
  return (
    <div ref={page} className="b-allowed" data-testid="allowed-section">
      {listed.some(hasRows) && (
        <p className="b-lead">{allowedPageLead(botHomes?.find((home) => home.current)?.name)}</p>
      )}
      {listed.length === 0 && <p className="b-hint">{ALLOWED_NONE}</p>}
      {listed.map((bot) => (
        <Fragment key={bot.id}>
          <h4 className="b-group b-allowed-bot">
            <Avatar bot={bot} />
            <span>{bot.name}</span>
          </h4>
          {hasRows(bot) && (
            <AllowedList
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
                  allowedRemoved(bot.name, bot.permissions !== "full"),
                )
              }
              mac={
                bot.canUseMac === true
                  ? {
                      title: macRowTitle(mac ?? machineName(connection), bot.macLevel),
                      off: mac === undefined,
                      onRemove: () =>
                        remove(bot, { type: "setBotComputer", on: false }, "Mac access off"),
                    }
                  : undefined
              }
            />
          )}
          {error?.botId === bot.id && (
            <p className="b-field-error" role="alert">
              {error.text}
            </p>
          )}
          {bot.keptAlways?.map((agent) => (
            <p key={agent} className="b-hint">
              {keptAlwaysLine(agent, bot.name)}
            </p>
          ))}
        </Fragment>
      ))}
      {free.length > 0 && (
        <p className="b-hint b-allowed-never" data-testid="never-ask">
          {free.slice(0, never.named).map((bot, index) => (
            <Fragment key={bot.id}>
              {never.between[index]}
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
          {never.after}
        </p>
      )}
    </div>
  );
}
