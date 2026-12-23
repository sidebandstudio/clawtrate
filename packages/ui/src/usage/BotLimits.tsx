// A bot's weekly limit and its week (#4659), as rows on its own page of Usage.
import type { Bot, BotWeek } from "@clawtrate/core";
import { useContext } from "react";
import { useClawtrateState } from "../bridge.tsx";
import { canChangeBots } from "../bots/line-words.ts";
import { requestBotSettings } from "../bots/settings-request.ts";
import { CalendarIcon, PauseIcon, SlidersIcon } from "../icons.tsx";
import { SettingsCard, SettingsGroup, SettingsRow } from "../settings/parts.tsx";
import { CloseSettings } from "../settings-close.ts";
import { useNow } from "./parts.tsx";
import {
  limitNow,
  limitRow,
  notReported,
  WEEK_LIMIT_WORDS as W,
  weekRow,
} from "./week-limit-words.ts";
import { useAgentName, WeekLimitButton } from "./WeekLimit.tsx";

export function BotLimits({
  bot,
  week,
  onOpen,
  onRemove,
}: {
  bot: Bot;
  week: BotWeek | null;
  onOpen: (botId: string) => void;
  onRemove: (bot: Bot) => void;
}) {
  const { connection } = useClawtrateState();
  const agent = useAgentName(bot.id);
  const now = useNow();
  const closeSettings = useContext(CloseSettings);
  const may = canChangeBots(connection);
  const limit = limitNow(bot, week, now);
  const held = week?.reports !== false;
  const row = limitRow(bot.name, limit, week);
  const daily = () => {
    closeSettings?.();
    requestBotSettings(bot.id, "run-limit");
  };
  return (
    <SettingsGroup
      heading={
        <>
          Limits for <bdi>{bot.name}</bdi>
        </>
      }
      foot={may ? undefined : W.managers}
    >
      <SettingsCard testId="week-limit-rows">
        <SettingsRow
          icon={held && row.paused ? <PauseIcon /> : <SlidersIcon />}
          title={row.title}
          line={
            held ? (
              limit === null && !may ? undefined : (
                row.line
              )
            ) : (
              <>
                {notReported(agent)} Use the{" "}
                <button type="button" className="link-button" onClick={daily}>
                  {W.dailyLimit}
                </button>{" "}
                instead.
              </>
            )
          }
        >
          {!held && limit !== null && may ? (
            <button type="button" className="button" data-size="sm" onClick={() => onRemove(bot)}>
              {W.remove}
            </button>
          ) : (
            <WeekLimitButton bot={bot} week={week} onOpen={onOpen} />
          )}
        </SettingsRow>
        {held && week && (
          <SettingsRow icon={<CalendarIcon />} title={W.week} line={weekRow(week).line}>
            {weekRow(week).value}
          </SettingsRow>
        )}
      </SettingsCard>
    </SettingsGroup>
  );
}
