// The destination is a task key, never a title. Two chats can have the same name, and whether a saved
// routine's next run will be sent there is the engine's own decision (`readRoutineTeam`).
import type { Bot, ClawtrateState, Routine, RoutineTeamCheck, Task } from "@clawtrate/core";
import { useContext, useState } from "react";
import { asksFirstNow, neverAsksNow } from "../bots/decides-itself.ts";
import { messagingRule } from "../bots/rule-words.ts";
import { requestBotSettings } from "../bots/settings-request.ts";
import { railTaskTitle, teamBotNames } from "../rail-task-title.ts";
import { OpenSettings } from "../settings-close.ts";
import { TEAM_ROUTE_NAME, TEAMS_NAME } from "../settings-meta.ts";
import { RECOVERY } from "./recovery-words.ts";
import { canManage } from "./runnable.ts";
import { useTeamCheck } from "./TeamRecovery.tsx";
import { teamHold } from "./words.ts";

type Checked = Extract<RoutineTeamCheck, { status: "read" }>;

/** A line of this summary: its words, with its one link where it has one. */
type Line = { text: string; link?: "teams" | "keep"; after?: string };

/** The most characters of a chat's title, of a list of names and of a change in the line above Save. */
const TITLE_MAX = 28;
const NAMES_MAX = 26;
const CHANGE_MAX = 44;

const shortTitle = (title: string) =>
  title.length <= TITLE_MAX ? title : `${title.slice(0, TITLE_MAX).replace(/\s+\S*$/u, "")}…`;

const counted = (n: number) => (n === 1 ? "1 bot" : `${n} bots`);

/** The bots of a chat by name, or how many there are where their names would take the line over. */
function membersOf(state: ClawtrateState, task: Task): string {
  const chat = task.teamChat!;
  const team = state.botTeams?.find(({ id }) => id === chat.teamId);
  const names = teamBotNames(chat.botIds, state.bots, team);
  return names.length <= NAMES_MAX ? names : counted(chat.botIds.length);
}

/** The first thing the engine says changed, as the reason, and whether there is more. */
function reasonOf(state: ClawtrateState, bot: Bot, changes: Checked["changes"]) {
  const first = changes[0]!;
  const more = changes.length > 1 ? " and more changed" : "";
  const nameOf = (id: string) => state.bots.find((each) => each.id === id)?.name ?? "A bot";
  const short = (name: string, other: string) => (name.length <= NAMES_MAX ? name : other);
  switch (first.kind) {
    case "removed":
      return "its team was removed";
    case "lead":
      return `${short(bot.name, "its bot")} no longer leads the team${more}`;
    case "job":
      return `${short(nameOf(first.botId), "a bot")}'s job in the team changed${more}`;
    case "goal":
      return `the team's goal changed${more}`;
    case "route":
      return `the team's ${TEAM_ROUTE_NAME} setting changed${more}`;
    default: {
      // Who left and who joined are one change: a bot was replaced.
      const ids = (kind: "left" | "joined") =>
        changes.flatMap((each) => (each.kind === kind ? [each.botId] : []));
      const said = (named: boolean) =>
        (["left", "joined"] as const)
          .flatMap((kind) => {
            const who = ids(kind);
            if (who.length === 0) return [];
            return named && who.length < 3
              ? `${who.map(nameOf).join(" and ")} ${kind}`
              : `${counted(who.length)} ${kind}`;
          })
          .join(" and ");
      const rest = changes.length > ids("left").length + ids("joined").length;
      const names = said(true);
      const what = names.length <= CHANGE_MAX ? names : said(false);
      return `its team changed: ${what}${rest ? ", and more changed" : ""}`;
    }
  }
}

/**
 * Why the engine would refuse the next run, one reason, and what to do. Nothing of a chat or an
 * answer: none will come.
 */
function stopped(
  state: ClawtrateState,
  routine: Routine,
  bot: Bot,
  check: Checked | null,
  task: Task | undefined,
): Line {
  if (!check) return { text: RECOVERY.check };
  const { hold, chat, changes } = check;
  if (!hold) return { text: `It's paused. ${RECOVERY.usable}` };
  const mayKeep = canManage(state.connection) && routine.cantReword !== true;
  if (mayKeep && check.confirmation) {
    const who = task?.teamChat && task.title === check.confirmation.chat;
    return {
      text: who
        ? `${RECOVERY.check.slice(0, -1)}: ${membersOf(state, task)}. `
        : `${RECOVERY.check} `,
      link: "keep",
    };
  }
  const because = (why: string) => `This can't run because ${why}.`;
  if (hold.kind === "team-lost" && changes.length === 0)
    return {
      text: `${because("its team chat is gone or couldn't be confirmed")} Make a new routine.`,
    };
  if (changes[0]?.kind === "removed")
    return { text: `${because(reasonOf(state, bot, changes))} Make a new routine.` };
  if (changes.length === 0)
    return chat?.settled
      ? {
          text: `${because("its team chat is settled")} Reopen the chat, or make a new routine.`,
        }
      : {
          text: `${because("its team or chat changed")} Check the team in `,
          link: "teams",
          after: ", or make a new routine.",
        };
  return {
    text: `${because(reasonOf(state, bot, changes))} Put the team back as it was in `,
    link: "teams",
    after: ", or make a new routine.",
  };
}

function approval(state: ClawtrateState, bot: Bot, hasOtherBot: boolean) {
  const rule = messagingRule(bot);
  if (rule === "off") return `${bot.name} can’t message other bots.`;
  if (rule === "asks" || asksFirstNow(state, bot)) {
    const what = rule === "asks" ? "messaging another bot" : "changes";
    return `${bot.name} asks before ${what}, so the run may wait for you.`;
  }
  if (neverAsksNow(state, bot))
    return hasOtherBot ? `${bot.name} can message another bot without asking.` : null;
  return "The run may wait for approval.";
}

export function RoutineSummary({
  inEditor = false,
  state,
  bot,
  hasOtherBot = true,
  newTask,
  taskKey,
  routine,
  saving = false,
  disabled,
  leave = (go) => go(),
  openTask,
  onKeep,
  close,
}: {
  inEditor?: boolean;
  state: ClawtrateState;
  bot: Bot;
  hasOtherBot?: boolean;
  newTask: boolean;
  taskKey: string | undefined;
  routine?: Routine | undefined;
  /** A new one for the team chat its form names at the top (`TeamChatLine`): not named again here. */
  saving?: boolean;
  disabled?: boolean;
  leave?: (go: () => void) => void;
  openTask?: ((botId: string, key: string) => void) | undefined;
  /** Confirms the team as the engine showed it, as the routine's own page does. */
  onKeep?: ((routine: Routine, proof: string) => void) | undefined;
  /** Closes the form it stands in. */
  close?: () => void;
}) {
  const held = routine && (routine.unconfirmedTeam || teamHold(routine)) ? routine : null;
  const [openedAt] = useState(() => Date.now());
  // Whether the next run will be refused is the engine's to say, of the routine as it is saved.
  const asked = held ?? (!newTask && taskKey !== undefined ? (routine ?? null) : null);
  const { check, clear, checking } = useTeamCheck(state, asked, openedAt, true);
  const openSettings = useContext(OpenSettings);
  const task = state.tasksByBot[bot.id]?.find(({ key }) => key === taskKey);
  const team = task?.teamChat;
  const rule = messagingRule(bot);

  if (routine && (held || check?.hold)) {
    const { text, link, after } = stopped(state, routine, bot, check, task);
    const proof = check?.confirmation?.proof;
    return (
      <p className="r-hint r-next-answer" data-testid="routine-summary">
        {text}
        {link === "teams" &&
          (openSettings ? (
            <button
              type="button"
              className="link-button"
              disabled={disabled}
              // The form would stand over Settings: it is left first.
              onClick={() =>
                leave(() => {
                  close?.();
                  openSettings("teams", false, team?.teamId ?? null);
                })
              }
            >
              {TEAMS_NAME}
            </button>
          ) : (
            TEAMS_NAME
          ))}
        {link === "keep" && (
          <button
            type="button"
            className="link-button"
            // A review that is read again needs its own proof.
            disabled={disabled || checking || !onKeep}
            onClick={() => leave(() => onKeep!(routine, proof!))}
          >
            {RECOVERY.keep}
          </button>
        )}
        {after}
      </p>
    );
  }

  const note = approval(state, bot, hasOtherBot);
  // The line above Save is short; an approval in a chat has room for the whole of it.
  const short = saving || routine !== undefined;
  const title = task && (short ? shortTitle(railTaskTitle(task)) : railTaskTitle(task));
  const members =
    task &&
    team &&
    (short
      ? membersOf(state, task)
      : teamBotNames(
          team.botIds,
          state.bots,
          state.botTeams?.find(({ id }) => id === team.teamId),
        ));
  const place = saving
    ? "this team chat"
    : team
      ? `“${title}”, with ${members}`
      : `“${title}” under ${bot.name}`;
  const destination = newTask
    ? `The next answer will be in a new task under ${bot.name}.`
    : task
      ? asked && !clear
        ? `It uses ${place}.`
        : // One not made yet: the engine makes none once the team isn't as it was at the ask.
          `The next answer will be in ${place}${!short && team ? `, if the team is still as it was when ${bot.name} asked` : ""}.`
      : taskKey
        ? "The destination chat isn't available here."
        : `Runs use the same task under ${bot.name}, created on the first run.`;
  return (
    <p className="r-hint r-next-answer" data-testid="routine-summary">
      {note && inEditor && newTask ? note : note ? `${destination} ${note}` : destination}
      {openTask && task && !team && !newTask && (
        <>
          {" "}
          <button
            type="button"
            className="link-button"
            disabled={disabled}
            onClick={() => leave(() => openTask(bot.id, task.key))}
          >
            Open chat
          </button>
        </>
      )}
      {note && (
        <>
          {" "}
          <button
            type="button"
            className="link-button"
            disabled={disabled}
            // In a chat nothing else closes the form.
            onClick={() =>
              leave(() => {
                close?.();
                requestBotSettings(bot.id, rule ? "rules" : "ask-first");
              })
            }
          >
            Bot settings
          </button>
        </>
      )}
    </p>
  );
}
