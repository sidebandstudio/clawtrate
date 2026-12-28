// The destination is a task key, never a title. Two chats can have the same name, and whether a saved
// routine's next run will be sent there is the engine's own decision (`readRoutineTeam`).
import type { Bot, ClawtrateState, Routine, RoutineTeamCheck, Task } from "@clawtrate/core";
import { useState } from "react";
import { asksFirstNow, neverAsksNow } from "../bots/decides-itself.ts";
import { messagingRule } from "../bots/rule-words.ts";
import { requestBotSettings } from "../bots/settings-request.ts";
import { railTaskTitle } from "../rail-task-title.ts";
import { changeWords, lostWords, RECOVERY, teamPlace } from "./recovery-words.ts";
import { canManage } from "./runnable.ts";
import { useTeamCheck } from "./TeamRecovery.tsx";
import { TEAM_HOLD, teamHold } from "./words.ts";

type Checked = Extract<RoutineTeamCheck, { status: "read" }>;

/**
 * What a routine whose next run the engine would refuse is saved with, and what has to be done, in
 * the words of its own page. Never that an answer will come.
 */
function stopped(
  state: ClawtrateState,
  routine: Routine,
  check: Checked | null,
  task: Task | undefined,
  place: string | undefined,
): (string | false)[] {
  if (!check) return [RECOVERY.check];
  const { hold, chat } = check;
  const mayKeep = canManage(state.connection) && routine.cantReword !== true;
  const confirmation = mayKeep ? check.confirmation : undefined;
  // The very chat it is saved with, never another one of its name.
  const saved =
    task !== undefined &&
    (chat?.key === task.key || confirmation?.chat === task.title) &&
    `It uses ${place}.`;
  if (!hold) return ["It's paused.", saved, RECOVERY.usable];
  if (confirmation) return [RECOVERY.check, saved, `Open the routine and choose ${RECOVERY.keep}.`];
  if (hold.kind === "team-lost") return [lostWords(hold.reason)];
  const changes = changeWords(
    check.changes,
    (botId) => state.bots.find(({ id }) => id === botId)?.name ?? "A bot",
  );
  return [
    ...[RECOVERY.check, saved, chat?.settled === true && RECOVERY.settled, ...changes],
    changes.length > 0 ? RECOVERY.untilBack : TEAM_HOLD.team.next,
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
  // Whether the next run will be refused is the engine's to say, of the routine as it is saved.
  const asked = held ?? (!newTask && taskKey !== undefined ? (routine ?? null) : null);
  const { check, clear } = useTeamCheck(state, asked, openedAt, true);
  const task = state.tasksByBot[bot.id]?.find(({ key }) => key === taskKey);
  const team = task && teamPlace(state, task);
  const place = task && (team ?? `“${railTaskTitle(task)}” under ${bot.name}`);
  const destination =
    routine && (held || check?.hold)
      ? stopped(state, routine, check, task, place).filter(Boolean).join(" ")
      : newTask
        ? `The next answer will be in a new task under ${bot.name}.`
        : task
          ? asked && !clear
            ? `It uses ${place}.`
            : // One not made yet: the engine makes none once the team isn't as it was at the ask.
              `The next answer will be in ${place}${!routine && team ? ` if the team is still as it was when ${bot.name} asked` : ""}.`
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
