// The destination is a task key, never a title. A team's current roster can differ from
// the bots in this particular chat, even when the two chats have the same name.
import type { Bot, ClawtrateState, Routine, Task } from "@clawtrate/core";
import { useState } from "react";
import { asksFirstNow, neverAsksNow } from "../bots/decides-itself.ts";
import { messagingRule } from "../bots/rule-words.ts";
import { requestBotSettings } from "../bots/settings-request.ts";
import { railTaskTitle } from "../rail-task-title.ts";
import { changeWords, teamPlace } from "./recovery-words.ts";
import { useTeamCheck } from "./TeamRecovery.tsx";
import { teamHold } from "./words.ts";

/** A chat keeps the bots it started with. A replacement can be visible before the first missed run. */
function changedMembers(state: ClawtrateState, task: Task) {
  const chat = task.teamChat;
  const team = state.botTeams?.find(({ id }) => id === chat?.teamId);
  if (!chat || !team) return [];
  const now = team.members.map(({ botId }) => botId);
  return [
    ...chat.botIds
      .filter((id) => !now.includes(id))
      .map((botId) => ({ kind: "left" as const, botId })),
    ...now
      .filter((id) => !chat.botIds.includes(id))
      .map((botId) => ({ kind: "joined" as const, botId })),
  ];
}

function approval(state: ClawtrateState, bot: Bot) {
  const rule = messagingRule(bot);
  if (rule === "off") return `${bot.name} can’t message other bots.`;
  if (rule === "asks" || asksFirstNow(state, bot)) {
    const what = rule === "asks" ? "messaging another bot" : "changes";
    return `${bot.name} asks before ${what}, so the run may wait for you.`;
  }
  if (neverAsksNow(state, bot)) return `${bot.name} can message another bot without asking.`;
  return "The run may wait for approval.";
}

export function RoutineSummary({
  state,
  bot,
  newTask,
  taskKey,
  routine,
  disabled,
  leave = (go) => go(),
  openTask,
}: {
  state: ClawtrateState;
  bot: Bot;
  newTask: boolean;
  taskKey: string | undefined;
  routine?: Routine | undefined;
  disabled?: boolean;
  leave?: (go: () => void) => void;
  openTask?: ((botId: string, key: string) => void) | undefined;
}) {
  const held = routine && (routine.unconfirmedTeam || teamHold(routine)) ? routine : null;
  const [openedAt] = useState(() => Date.now());
  const { check } = useTeamCheck(state, held, openedAt);
  const task = state.tasksByBot[bot.id]?.find(({ key }) => key === taskKey);
  const team = task && teamPlace(state, task);
  const place = task && (team ?? `“${railTaskTitle(task)}” under ${bot.name}`);
  const changes = changeWords(
    check?.changes ?? (!held && task && !newTask ? changedMembers(state, task) : []),
    (botId) => state.bots.find(({ id }) => id === botId)?.name ?? "A bot",
  );
  const destination =
    held || changes.length > 0
      ? [
          "Check the team before this runs again.",
          task && (!held || check?.chat?.key === task.key) && `It uses ${place}.`,
          check?.confirmation &&
            task?.title === check.confirmation.chat &&
            team &&
            `Check ${team}.`,
          ...changes,
        ]
          .filter(Boolean)
          .join(" ")
      : newTask
        ? `The next answer will be in a new task under ${bot.name}.`
        : task
          ? `The next answer will be in ${place}.`
          : taskKey
            ? "The destination chat isn't available here."
            : `Runs use the same task under ${bot.name}, created on the first run.`;
  const rule = messagingRule(bot);
  return (
    <p className="r-hint r-next-answer" data-testid="routine-summary">
      {`${destination} ${approval(state, bot)}`}{" "}
      {openTask && task && !held && !newTask && (
        <>
          <button
            type="button"
            className="link-button"
            disabled={disabled}
            onClick={() => leave(() => openTask(bot.id, task.key))}
          >
            Open chat
          </button>{" "}
        </>
      )}
      <button
        type="button"
        className="link-button"
        disabled={disabled}
        onClick={() => leave(() => requestBotSettings(bot.id, rule ? "rules" : "ask-first"))}
      >
        Bot settings
      </button>
    </p>
  );
}
