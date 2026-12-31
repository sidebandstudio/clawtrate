import { BOT_COMMANDS_DECIDERS } from "./bots/agent-commands.ts";
import { LEARNED_DECIDERS } from "./bots/learned.ts";
import { SKILL_CHANGE_DECIDERS } from "./bots/skill-changes.ts";
import { ASKED_BOT_DECIDERS } from "./bots/asked.ts";
import { MAKE_DECIDERS } from "./bots/make.ts";
import { CHANGE_DECIDERS } from "./bots/changes.ts";
import { MAC_LEVEL_DECIDERS } from "./bots/mac-level.ts";
import { OWN_SETTING_DECIDERS } from "./bots/own-settings.ts";
import { RUN_SETTING_DECIDERS } from "./bots/run-settings.ts";
import { WIDGET_DECIDERS } from "./widgets.ts";
import { APP_DECIDERS } from "./apps/apps.ts";
import { INSTALL_LINE_DECIDERS } from "./agents/install-line.ts";
import { SETTING_CHANGE_DECIDERS } from "./setting-changes.ts";
import { ASKED_UPDATE_DECIDERS } from "./asked-update.ts";
import { COMPUTER_ADD_DECIDERS } from "./computer-adds.ts";
import { APP_SETTING_DECIDERS } from "./app-settings.ts";
import { COMPUTER_NAME_DECIDERS } from "./computer-renames.ts";
import { DEVICE_CHANGE_DECIDERS } from "./device-changes.ts";
import { BOT_DECIDERS, missingFolderLine } from "./bots/record.ts";
import { BOT_TEAM_CHAT_DECIDERS } from "./bots/team-chat.ts";
import { TEAM_PLAN_DECIDERS } from "./bots/team-plan.ts";
import { BOT_TEAM_DECIDERS } from "./bots/teams.ts";
import { BRIEF_DECIDERS } from "./briefs/commands.ts";
import { PROPOSE_DECIDERS } from "./briefs/propose.ts";
import { CALL_DECIDERS, finishedCut } from "./calls/record.ts";
import { CHAT_DECIDERS } from "./chat/commands.ts";
import { BOT_CHANGE_DECIDERS, LINE_UNDO_DECIDERS } from "./checkins/bot-changes.ts";
import { CHECKIN_DECIDERS } from "./checkins/commands.ts";
import { CONNECTION_DECIDERS } from "./connections/record.ts";
import { PERSON_DECIDERS } from "./devices/people-commands.ts";
import { PEOPLE_DECIDERS } from "./devices/people.ts";
import { SETTINGS_DECIDERS } from "./settings.ts";
import { T3_HEARD_DECIDERS } from "./t3code/heard.ts";
import { T3_DECIDERS } from "./t3code/record.ts";
import { subscriptionDeciders } from "./subscriptions/record.ts";
import { TASK_DECIDERS } from "./tasks/commands.ts";
import { MAIN_TASK_DECIDERS } from "./tasks/main.ts";
import { IMPORT_DECIDERS, IMPORT_WORK_DECIDERS } from "./import/record.ts";
import { IMPORT_SETTLE_DECIDERS } from "./import/started.ts";
import { MOVE_DECIDERS } from "./move.ts";
import { PUT_DECIDERS } from "./tools/put.ts";
import { TOOL_DECIDERS } from "./tools/record.ts";
import { branchTask } from "./turns/branch.ts";
import { HAND_TO_DECIDERS } from "./turns/hand-to.ts";
import { RETRY_DECIDERS } from "./turns/retry.ts";
import { RUN_LIMIT_DECIDERS } from "./turns/run-limit.ts";
import { MESSAGE_SETTLE_DECIDERS } from "./turns/settle.ts";
import { personPastWeek, weekLines } from "./turns/week-limit.ts";
import {
  FIRST_MESSAGE_FILES,
  firstMessage,
  TURN_DECIDERS,
  whyCommandRefused,
  whyNotRunnable,
  withHandedEnds,
} from "./turns/commands.ts";
import type { Command, Decider, NewEvent, StateView } from "./types.ts";

const text = (command: Command, key: string): string | undefined => {
  const value = command.payload[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
};

/**
 * A turn's end makes each of its replies still streaming whole (`turn.ended`'s projector), however
 * it ends: its program's end, a Stop, a session that closed, or the engine settling a turn it left
 * running when it opens again. A reply spoken on a call that ended meanwhile is cut once it is
 * whole, as when a whole message comes (`finishedCut`): each `turn.ended` among `events` is followed
 * by the `call.incomplete` it makes, once a call, with the text this same decision gave the reply.
 */
function withEndedCuts(state: StateView, events: readonly NewEvent[]): NewEvent[] {
  const texts = new Map<string, string>();
  const cut = new Set<string>();
  const out: NewEvent[] = [];
  for (const event of events) {
    out.push(event);
    const { payload } = event;
    if (event.kind === "bot.message" && typeof payload.messageId === "string")
      texts.set(payload.messageId, String(payload.text ?? ""));
    if (event.kind === "call.incomplete") cut.add(String(payload.callId));
    if (event.kind !== "turn.ended" || event.taskId === undefined) continue;
    const turnId = payload.turnId;
    // A spoken steer may since have been queued as its own turn. The reply keeps the call
    // it had on its first piece even when the steer no longer belongs to this turn.
    if (typeof turnId !== "string" || !state.hasStreamingCallReply(event.taskId, turnId)) continue;
    for (const message of state.messages(event.taskId)) {
      const callId = message.call?.id;
      if (message.turnId !== turnId || message.role !== "bot" || callId === undefined) continue;
      if (message.status !== "streaming" || cut.has(callId)) continue;
      for (const each of finishedCut(
        state,
        message.id,
        callId,
        texts.get(message.id) ?? message.text,
      )) {
        cut.add(callId);
        out.push(each);
      }
    }
  }
  return out;
}

/**
 * `decide`, with what its turns' ends make of replies spoken on a call (`withEndedCuts`), the end
 * of a handed message's run it leaves with no retry to come (`withHandedEnds`), and the lines a
 * bot's weekly limit has its main chat say as runs end (`weekLines`).
 */
const cuttingEnds =
  (decide: Decider): Decider =>
  (state, command, newId) => {
    const decision = decide(state, command, newId);
    if ("refused" in decision) return decision;
    const events = withHandedEnds(state, decision.events, command.at);
    if (!events.some((event) => event.kind === "turn.ended"))
      return events === decision.events ? decision : { ...decision, events: [...events] };
    const cut = withEndedCuts(state, events);
    return { ...decision, events: [...cut, ...weekLines(state, cut, command.at, newId)] };
  };

/** Built-in deciders, one a command kind. */
const BUILT_IN: Record<string, Decider> = {
  /**
   * A task of a ready bot; with `text` or `links`, with its first message in the same write, which
   * starts its turn, or nothing at all when that message is refused.
   */
  "task.create"(state, command, newId) {
    const botId = text(command, "botId");
    if (botId === undefined) return { refused: "A task needs a bot." };
    const bot = state.bot(botId);
    if (bot?.status !== "ready" || bot.failure === "missing")
      return { refused: missingFolderLine(bot) ?? "That bot is not ready." };
    const { payload } = command;
    if (payload.files !== undefined) return { refused: FIRST_MESSAGE_FILES };
    const taskId = newId();
    const title = text(command, "title") ?? "";
    const created = { kind: "task.created", taskId, payload: { botId, title } };
    if (payload.text === undefined && payload.links === undefined) {
      return { events: [created], effects: [] };
    }
    // Its first message is refused as `message.send` refuses one, before anything is kept: a new
    // task has no model of its own.
    const unsendable =
      whyNotRunnable(state, { botId, model: null }) ??
      whyCommandRefused(state, botId, payload.text);
    if (unsendable !== undefined) return { refused: unsendable };
    const sent = firstMessage(state, botId, taskId, title, payload, newId);
    if ("refused" in sent) return sent;
    // New work: refused at the bot's weekly limit, last, so another refusal says its own.
    const pastWeek = personPastWeek(state, bot, command);
    if (pastWeek !== undefined) return pastWeek;
    return { events: [created, ...sent.events], effects: sent.effects };
  },

  ...TURN_DECIDERS,
  ...RETRY_DECIDERS,
  ...RUN_LIMIT_DECIDERS,
  ...HAND_TO_DECIDERS,
  "task.branch": branchTask,

  /** A message reaches only a ready bot's task. */
  "message.send"(state, command, newId) {
    const taskId = text(command, "taskId");
    const task = taskId === undefined ? undefined : state.task(taskId);
    const bot = task && state.bot(task.botId);
    if (task !== undefined && (bot?.status !== "ready" || bot.failure === "missing")) {
      return { refused: missingFolderLine(bot) ?? "That bot is not ready." };
    }
    return (TURN_DECIDERS["message.send"] as Decider)(state, command, newId);
  },

  ...TASK_DECIDERS,
  ...MAIN_TASK_DECIDERS,
  ...BOT_DECIDERS,
  ...MAKE_DECIDERS,
  ...ASKED_BOT_DECIDERS,
  ...LEARNED_DECIDERS,
  ...OWN_SETTING_DECIDERS,
  ...MAC_LEVEL_DECIDERS,
  ...RUN_SETTING_DECIDERS,
  ...SETTING_CHANGE_DECIDERS,
  ...COMPUTER_NAME_DECIDERS,
  ...APP_SETTING_DECIDERS,
  ...COMPUTER_ADD_DECIDERS,
  ...DEVICE_CHANGE_DECIDERS,
  ...SKILL_CHANGE_DECIDERS,
  ...INSTALL_LINE_DECIDERS,
  ...ASKED_UPDATE_DECIDERS,
  ...BOT_COMMANDS_DECIDERS,
  ...BOT_TEAM_DECIDERS,
  ...TEAM_PLAN_DECIDERS,
  ...BOT_TEAM_CHAT_DECIDERS,
  ...APP_DECIDERS,
  ...WIDGET_DECIDERS,
  ...IMPORT_DECIDERS,
  ...IMPORT_WORK_DECIDERS,
  ...IMPORT_SETTLE_DECIDERS,
  ...MESSAGE_SETTLE_DECIDERS,
  ...MOVE_DECIDERS,
  ...TOOL_DECIDERS,
  ...BRIEF_DECIDERS,
  ...PROPOSE_DECIDERS,
  ...PUT_DECIDERS,
  ...CHAT_DECIDERS,
  ...CHECKIN_DECIDERS,
  ...BOT_CHANGE_DECIDERS,
  ...LINE_UNDO_DECIDERS,
  ...CALL_DECIDERS,
  ...subscriptionDeciders(),
  ...CONNECTION_DECIDERS,
  ...SETTINGS_DECIDERS,
  ...T3_DECIDERS,
  ...T3_HEARD_DECIDERS,
  ...PEOPLE_DECIDERS,
  ...PERSON_DECIDERS,
  ...CHANGE_DECIDERS,
};

/** The built-in deciders, each with what its turns' ends make of replies spoken on a call. */
export const DECIDERS: Record<string, Decider> = Object.fromEntries(
  Object.entries(BUILT_IN).map(([kind, decide]) => [kind, cuttingEnds(decide)]),
);
