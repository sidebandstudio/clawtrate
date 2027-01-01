// A bot that asks before changes, or before each use of a tool (`askFirst`), waits for the person's
// yes before a call of one of the engine's own tools that asks does anything. The engine puts up the
// card itself, as every call of a tool passes here, whichever program made it. A call that would be
// refused gets no card. A yes is for that one call, exactly as its card said it, and everything is
// checked again after it.
import { randomUUID } from "node:crypto";
import {
  CARD_TEXT_MAX_CHARS,
  cardDetails,
  engineToolPrompt,
  type RequestOption,
  runsWithNoCard,
} from "@clawtrate/agents";
import { modelsFor } from "../bots/effort.ts";
import { folderHeldNow } from "../bots/look-at-folder.ts";
import { ENGINE_CARD } from "../chat/tables.ts";
import { usableTimeZone } from "../situation.ts";
import { billedByUse, MODEL_COST, subscriptionName } from "../subscriptions/record.ts";
import type { StateView } from "../types.ts";
import { DECLINE } from "../turns/commands.ts";
import { AGENT_NAMES, type ChatGoing, isOffered, type RequestAction } from "../wire/frames.ts";
import type { ComputerRequests } from "../computer-requests.ts";
import { COMPUTERS_WORDS } from "./computers.ts";
import { accountOf, calendarAsked, draftAsked, refusedAccess, usedFor } from "./google.ts";
import { hidesPaths } from "./key-review.ts";
import { botNamed } from "./message-bot.ts";
import { scheduleFiles } from "./record.ts";
import { routineTarget } from "./schedule-check-in.ts";
import { SIGN_IN_WORDS, signInFor } from "./sign-in.ts";
import {
  DECLINED,
  NOTHING_DONE,
  NOT_ANSWERED,
  STOPPED,
  goesOn,
  refuse,
  runningTurn,
  type Tool,
  ToolRefusal,
  type ToolContext,
} from "./tool.ts";
import { WRITE_TOOL } from "./written.ts";

const ALLOW = "allow_once";
/** With a team, only the original owner allows this tool's card, as a sign-in's. */
const ADD_SUBSCRIPTION = "add_subscription";
const OPTIONS: readonly RequestOption[] = [
  { id: ALLOW, label: "Allow" },
  { id: DECLINE, label: "Decline" },
];

export { DECLINED, NOT_ANSWERED, STOPPED };
/**
 * What a call to save a draft is told once the bot's access ended while its card waited. The first
 * line is the reason its row shows.
 */
export const ACCESS_ENDED =
  "Access to save Gmail drafts on this account ended before this was answered.\n" +
  "This call saved nothing. Only the owner can restore access.";
export const CHANGED =
  "What this would do changed while the person was deciding, so their yes doesn't cover it. " +
  `${NOTHING_DONE} Ask again if it should still happen.`;
export const TOO_LONG =
  "The person has to be able to read all of this before they decide, so it can be at most " +
  `${CARD_TEXT_MAX_CHARS.toLocaleString("en-US")} characters. ${NOTHING_DONE}`;

/** Its card, or the run it was in, ended with no yes that covers the call: the tool never ran. */
export class NotAllowed extends ToolRefusal {}

const notAllowed = (why: string): never => {
  throw new NotAllowed(why);
};

/**
 * Whether a call of `tool` waits for a yes when its bot asks. `count`, for a tool of
 * `OWN_TASK_TOOLS`: how many of their calls the turn has made, this one included. A tool that isn't
 * listed as free asks.
 */
export const asksFirst = (tool: Tool, count?: number): boolean =>
  tool.ownCard !== true && !runsWithNoCard(tool.name, count);

/**
 * A card's words for the call, with each name as it is now: the bot a message goes to, the bot
 * whose effort or model changes, the subscription a bot moves to, or the bot's own routine a change is for or
 * task a message goes to; or the subscription whose sign-in opens, or the computer connected again.
 */
function cardWords(
  state: StateView,
  botId: string,
  tool: string,
  input: Record<string, unknown>,
  computers: ComputerRequests | undefined,
  asks: boolean,
  from: string | undefined,
  chat: ChatGoing | undefined,
): string {
  if (tool === "connect_computer_again") {
    // An id no list gave was refused before this.
    const name = computers?.nameOf(String(input.computer));
    if (name !== undefined) return COMPUTERS_WORDS.card(name);
  }
  if (tool === "rename_computer") {
    const name = computers?.nameOf(String(input.computer));
    if (name !== undefined) return COMPUTERS_WORDS.renameCard(name, String(input.name).trim());
  }
  if (tool === "sign_in_agent" && isOffered(input.agent)) {
    // One the record doesn't have was refused before this.
    const target = signInFor(state, input.agent, input.subscription);
    if (target !== undefined) return SIGN_IN_WORDS.card(target.program, target.name);
  }
  const calendar = calendarAsked(state, tool, input);
  if (calendar !== undefined) return calendar;
  const routine =
    typeof input.routine_id === "string" ? state.checkIn(input.routine_id) : undefined;
  const task =
    tool === WRITE_TOOL && typeof input.task_id === "string"
      ? state.task(input.task_id)
      : undefined;
  const named =
    tool === "message_bot" ||
    ((tool === "set_bot_model" || tool === "set_effort") && input.bot !== undefined);
  const bot = named
    ? botNamed(state.bots(), String(input.bot))
    : tool === "set_effort" || tool === "set_bot_model"
      ? state.bot(botId)
      : undefined;
  const subscription =
    tool === "set_bot_model" ? state.subscription(String(input.subscription)) : undefined;
  // By its name in the list, unless another there has the same.
  const models =
    bot && subscription
      ? modelsFor(state, { ...bot, agent: subscription.agent, subscription: subscription.id })
      : [];
  const model = models.find(({ id }) => id === input.model);
  const alone = models.filter(({ name }) => name === model?.name).length === 1;
  const words = engineToolPrompt(tool, input, {
    // The zone the engine runs in, and tells the bot the time in.
    timeZone: usableTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone),
    asks,
    ...(from !== undefined && { from }),
    ...(chat && { chat: chat.part ? "part" : "whole" }),
    ...(bot && { botName: bot.name }),
    ...(routine?.botId === botId && { routineName: routine.name }),
    ...(subscription && {
      subscriptionName: subscriptionName(subscription),
      program: AGENT_NAMES[subscription.agent],
      moves: bot !== undefined && bot.subscription !== subscription.id,
      ...(model && alone && { modelName: model.name }),
    }),
    ...(task?.botId === botId && { taskTitle: task.title }),
  });
  const costs = bot?.worksOn === null && subscription && billedByUse(state, subscription.id);
  return costs ? `${words}\n${MODEL_COST}` : words;
}

/**
 * What the card's words stand for, where the record can change it and leave the words the same: the
 * bot a name is, as a name can pass to another bot, and the computer a message to it goes to; how the
 * bot that `make_bot` makes will ask, as it takes that from its maker; or the draft a call would save
 * and the account it is on, which can be renamed. A routine or a task needs none: a call names it by
 * its id.
 */
function standsFor(
  state: StateView,
  botId: string,
  tool: string,
  input: Record<string, unknown>,
): string | undefined {
  if (tool === "make_bot") return state.bot(botId)?.permissions;
  const asked = draftAsked(state, tool, input);
  if (asked !== undefined) return JSON.stringify(asked);
  if (tool !== "message_bot" && tool !== "set_bot_model") return undefined;
  const bot = typeof input.bot === "string" ? botNamed(state.bots(), input.bot) : undefined;
  return tool === "message_bot" && bot?.worksOn != null ? `${bot.id} ${bot.worksOn}` : bot?.id;
}

/**
 * Puts the call to the person and returns once they say yes to it and it may still run; anything
 * else is a refusal the agent reads, with nothing done. `held` throws why the call can't run for a
 * reason that isn't the tool's own. The card closes with the call, the turn or a Stop, and an answer
 * after that is refused. The request names the call's work item when the call came with its ticket.
 * The caller makes the final check synchronously with starting the tool, after the await. It
 * returns the files and chat messages the call may send.
 * `ruleAsked`: the bot asks about this tool before each use, whatever its other settings.
 */
export async function askPerson(
  tool: Tool,
  input: Record<string, unknown>,
  context: ToolContext,
  held: () => void,
  ruleAsked: boolean,
): Promise<() => Pick<ToolContext, "approved" | "approvedChat">> {
  const { record, botId, signal } = context;
  /** A call that ran nothing and had no card: a try on an account all the same. */
  const notRun = (error: unknown): never => {
    refusedAccess(record, botId, tool.name, input);
    throw error;
  };
  let turnId: string;
  try {
    turnId = runningTurn(context);
  } catch (error) {
    return notRun(error);
  }
  const target =
    tool.name === "schedule_check_in" ? routineTarget(input.new_task_each_time) : undefined;
  // The same words can name a different file by the time the person answers. Even no
  // matching file is a choice. A selection that became ambiguous no longer matches either.
  const scheduleNow = () =>
    target &&
    record.view((state) => {
      const files = scheduleFiles(state, context.taskId, target, input.text, input.files);
      return JSON.stringify({
        destination: target === "one-task" ? state.teamDestination(context.taskId) : undefined,
        files: Array.isArray(files) ? files.map(({ id, hash }) => [id, hash]) : null,
      });
    });
  const approved = await tool.outgoing?.(input, context);
  const asked = approved === undefined ? context : { ...context, approved };
  // Named as a key, a file is named to the owner alone, who is asked about it once more after this.
  const { path, files: paths } = input;
  const hidden =
    approved !== undefined &&
    record.view((state) =>
      hidesPaths(state, [
        path,
        ...(Array.isArray(paths) ? paths : []),
        ...approved.map((f) => f.name),
      ]),
    );
  // What was said by now: what comes while the card waits doesn't go with a yes to it.
  const chat = tool.sends?.(input, context);
  /** Checks all that must hold for the call to run, and gives its card's words and their meaning. */
  const checked = () => {
    if (signal.aborted || !goesOn(context)) return notRun(new NotAllowed(STOPPED));
    held();
    const refused = tool.refusal?.(input, asked);
    if (refused !== undefined) return notRun(new ToolRefusal(refused));
    return record.view((state) => ({
      prompt: cardWords(
        state,
        botId,
        tool.name,
        input,
        context.computers,
        // A bot it makes asks as it does itself, now or to the end of this run.
        state.bot(botId)?.permissions === "ask" || context.stillAsks?.(turnId) === true,
        context.offered?.from,
        chat?.said,
      ),
      meant: standsFor(state, botId, tool.name, input),
    }));
  };
  const accountNow = () => record.view((state) => accountOf(state, tool.name, input));

  const { prompt, meant } = checked();
  const account = accountNow();
  const schedule = scheduleNow();
  /** A no to a use of an account is in the history of the one the card named, as every refusal is. */
  const refusedThere = (why: string) => {
    if (account !== undefined) refusedAccess(record, botId, tool.name, input, account);
    return notAllowed(why);
  };
  const draft = record.view((state) => draftAsked(state, tool.name, input))?.draft;
  // A calendar read's card has all of it in its words.
  const details =
    usedFor(tool.name) === "calendar-read" ? undefined : cardDetails(tool.name, input);
  if (details?.textCut) return refuse(TOO_LONG);
  const requestId = `${ENGINE_CARD}${randomUUID()}`;
  const request = {
    turnId,
    requestId,
    kind: "approval",
    prompt,
    options: [...OPTIONS],
    status: "open",
    // Only a call known by its item from its start: a receipt comes with the answer, too late here.
    ...(context.itemId !== undefined && { itemId: context.itemId }),
    ...details,
    ...(draft !== undefined && { action: { kind: "access", draft } }),
    ...(ruleAsked && { ruleAsked }),
    ...(hidden || (tool.name === ADD_SUBSCRIPTION && record.view((state) => state.team()))
      ? { ownerOnly: true }
      : {}),
    ...(approved !== undefined && { files: approved.map(({ name, size }) => ({ name, size })) }),
    ...(target && { routineTarget: target }),
    ...(tool.sends && { toBot: { ...(chat?.said && { chat: chat.said }) } }),
  };
  // The record closes the card of a draft as the bot's access ends (`draftsWithoutAccess`): its call
  // is told once that is kept.
  const closed = new AbortController();
  const stop =
    draft === undefined || account === undefined
      ? undefined
      : record.subscribe(({ kind, payload }) => {
          if (kind !== "request.changed" || payload.requestId !== requestId) return;
          if ((payload.action as RequestAction | undefined)?.accessEnded === true) closed.abort();
        });
  if (stop !== undefined)
    record.pendingDrafts.set(requestId, {
      ...{ turnId, botId, connectionId: account! },
      held: () => folderHeldNow(record, context.botsRoot, botId),
    });
  const answer = await context
    .awaitAnswer(
      turnId,
      requestId,
      () => context.commit("turn.request", request).events.length > 0,
      AbortSignal.any([signal, closed.signal]),
    )
    .finally(() => {
      stop?.();
      record.pendingDrafts.delete(requestId);
    });
  if (closed.signal.aborted) return refusedThere(ACCESS_ENDED);
  if (answer === undefined) {
    // Nobody waits for it now: the card closes, so no yes is taken with nothing left to run.
    if (record.view((state) => state.request(turnId, requestId))?.status === "open")
      context.commit("turn.request", { ...request, status: "dismissed", unanswered: true });
    // A Stop can come right after the yes: then the run was stopped, not left without an answer.
    return notAllowed(goesOn(context) ? NOT_ANSWERED : STOPPED);
  }
  if (!("optionId" in answer) || answer.optionId !== ALLOW) return refusedThere(DECLINED);
  return () => {
    // First of all, as each check below goes by the address, which can be another account's by now.
    if (accountNow() !== account || scheduleNow() !== schedule) return refusedThere(CHANGED);
    const now = checked();
    // A task a message goes to is the one its id names, whatever its agent calls it meanwhile. The
    // days of a calendar read are settled, and are only said with their year once another has begun.
    const settled = tool.name === WRITE_TOOL || usedFor(tool.name) === "calendar-read";
    if ((now.prompt !== prompt && !settled) || now.meant !== meant) return refusedThere(CHANGED);
    return {
      ...(approved !== undefined && { approved }),
      ...(tool.sends && { approvedChat: chat?.approved ?? { ids: [], left: 0 } }),
    };
  };
}
