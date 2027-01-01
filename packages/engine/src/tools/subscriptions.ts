// The Clawtrate tools of Settings › Providers and a bot's model: a bot lists the subscriptions
// and their models, moves a bot to another agent, subscription or model, reads a subscription's
// models again, and adds a named subscription. Each goes through the one engine command or call the
// app's own button sends (`agents.look`, `bot.update`, `subscription.add`), changes only what it
// names, and reads the result back. No tool takes a key, or a folder.
import { levelName } from "@clawtrate/agents";
import { settingRefusal } from "../setting-refusal.ts";
import { z } from "zod";
import type { Payload } from "../types.ts";
import type { BotRow } from "../bots/record.ts";
import { botNamed } from "./message-bot.ts";
import { signInOpens } from "./sign-in.ts";
import {
  defineTool,
  refuse,
  receiptRefusal,
  STOPPED,
  type Tool,
  type ToolContext,
  type ToolPrograms,
} from "./tool.ts";
import { runsWithoutModel } from "../turns/commands.ts";
import type { SubscriptionLook } from "../agents/setup.ts";
import {
  AGENT_NAMES,
  isOffered,
  type BotAgent,
  type PlaceTarget,
  type ShellAgent,
  type ShellModel,
  type ShellSubscription,
} from "../wire/frames.ts";
import {
  billedByUse,
  botAddRefusal,
  subscriptionName,
  type Subscription,
} from "../subscriptions/record.ts";
import { clockTime } from "../checkins/commands.ts";
import { usableTimeZone } from "../situation.ts";
import { effortOn, shownList } from "../agents/models.ts";
import type { ChatModel } from "../tasks/own-model.ts";
import { personBegan } from "../turns/run-limit.ts";
import { changeSetting } from "./change-setting.ts";

/** What a model id names for the agent's own choice, as the app's model menus name it. */
export const OWN_CHOICE = "default";

/** Every refusal these tools give: fixed sentences, none made of a call's input. */
export const SUBSCRIPTION_REFUSALS = {
  noPrograms: "Clawtrate doesn't look at agents' programs on the bot's computer.",
  noBot: "No bot has that name. Call list_subscriptions for the bots.",
  noSubscription: "That subscription isn't listed. Call list_subscriptions for the ids.",
  noModel:
    "That model isn't on that subscription's list. Call list_subscriptions for its models, or " +
    "refresh_models to read them again.",
  notReady: "That bot isn't ready to change.",
  lookFailed: "Clawtrate couldn't look at that subscription's program just now. Nothing changed.",
} as const;

/**
 * Its refusals on another computer, where a bot changes only itself and has neither
 * list_subscriptions nor refresh_models to call (#2531).
 */
export const ELSEWHERE_REFUSALS = {
  otherBot: "On another computer, a bot can change only its own model.",
  noSubscription:
    "On another computer, a bot runs only on an agent's own subscription, named by that agent's " +
    "id, such as claude or codex.",
  noModel: "That model isn't on that subscription's list.",
} as const;

/** `agent`'s program is there as a launcher Clawtrate doesn't start (`ShellAgent.launcherRefused`). */
export const refusedCopy = (agent: BotAgent): string =>
  `${AGENT_NAMES[agent]} is on the bot's computer, but Clawtrate can't start that copy`;

/** `agent`'s program is there and doesn't start (`ShellAgent.doesntStart`). */
export const brokenCopy = (agent: BotAgent): string =>
  `${AGENT_NAMES[agent]} is installed on the bot's computer, but it doesn't start`;
const DOESNT_START = "its program is on the bot's computer, but it doesn't start";

/** Why the program in `row` can't be started, when it is there. */
const cantStart = (row: ShellAgent | undefined): string | undefined =>
  row?.doesntStart
    ? brokenCopy(row.agent)
    : row?.launcherRefused
      ? refusedCopy(row.agent)
      : undefined;

/** add_subscription's own refusals, before the engine's: fixed sentences. */
export const ADD_TOOL_REFUSALS = {
  elsewhere: "On another computer, a bot can't add a subscription.",
  notHere: (agent: BotAgent, refused = false) =>
    `${refused ? refusedCopy(agent) : `${AGENT_NAMES[agent]} isn't on the bot's computer`}, so a subscription can't be added for it.`,
  noSignIn: (agent: BotAgent) =>
    `Clawtrate can't start ${AGENT_NAMES[agent]}'s sign-in on the bot's computer, so a subscription ` +
    "can't be added for it here.",
} as const;

/** Why a bot that asks first isn't moved to an agent the engine can't hold to it. */
export const asksFirstRefusal = (bot: string) =>
  `${bot} asks before changes, and that agent can't be held to it. ` +
  `Only the person can make this move. Nothing was changed.`;

const need = (context: ToolContext): ToolPrograms =>
  context.programs ?? refuse(SUBSCRIPTION_REFUSALS.noPrograms);

/** An engine call as the app sends it: its value, or its refusal in the engine's own words. */
export async function called(
  programs: ToolPrograms,
  kind: string,
  payload: Record<string, unknown>,
  signal: AbortSignal,
  refusedAt?: () => PlaceTarget | undefined,
): Promise<unknown> {
  const call = programs.callers[kind];
  if (call === undefined) return refuse(SUBSCRIPTION_REFUSALS.noPrograms);
  const answered = await call(payload, signal);
  if (!("refused" in answered)) return answered.value;
  const target = refusedAt?.();
  return refuse(target ? settingRefusal(answered.refused, target) : answered.refused);
}

export const agentRow = (programs: ToolPrograms, agent: BotAgent): ShellAgent | undefined =>
  programs.list().find((each) => each.agent === agent);

/**
 * Whether the bot can open `subscription`'s sign-in page in this turn: the engine can start its
 * agent's sign-in here, and `sign_in_agent` would take this turn's words. Else the person signs it
 * in, as from a routine's run, a paired device, or for an agent signed in from Terminal.
 */
export const opensSignIn = (
  context: ToolContext,
  programs: ToolPrograms,
  subscription: Pick<Subscription, "agent" | "id">,
) => {
  const row = agentRow(programs, subscription.agent);
  return (
    (row?.canSignIn === true || row?.signsInBy === "page") &&
    signInOpens(subscription.agent, subscription.id, context)
  );
};

/** A missing program is shared by its subscriptions. A named sign-in belongs to just one. */
function repair(subscription: Subscription, state?: string): PlaceTarget {
  return subscription.isDefault || state === "not-found"
    ? { place: "agent", id: subscription.agent }
    : { place: "subscription", id: subscription.id };
}

/** Name the bot's computer only when another device can't start this sign-in. */
export const signInPlace = (
  programs: ToolPrograms,
  agent: BotAgent,
  otherwise = "the person signs it in",
): string =>
  agentRow(programs, agent)?.canSignIn === true &&
  programs.list(true).find((each) => each.agent === agent)?.canSignIn !== true
    ? "the person signs it in on the bot's computer"
    : otherwise;

/** The models the agent's own subscription's last look listed; null where it listed none. */
function agentListed(programs: ToolPrograms, agent: BotAgent): readonly ShellModel[] | null {
  const row = agentRow(programs, agent);
  return row?.modelsListed === true ? row.models : null;
}

/** The models `subscription`'s own last look listed; null where it listed none. */
export function ownListed(
  context: ToolContext,
  programs: ToolPrograms,
  subscription: Subscription,
): readonly ShellModel[] | null {
  if (subscription.isDefault) return agentListed(programs, subscription.agent);
  const kept = context.record.view((state) => state.subscriptionState(subscription.id));
  const own = shownList(kept?.models ?? null, kept?.modelsAt ?? null);
  return own.modelsListed ? own.models : null;
}

/**
 * The models a bot on `subscription` chooses from, as the app's menus list them: a named one's
 * own list when it has one, else its agent's. Never an id the program didn't list.
 */
const modelsOf = (context: ToolContext, programs: ToolPrograms, subscription: Subscription) =>
  ownListed(context, programs, subscription) ?? agentListed(programs, subscription.agent) ?? [];

/** A model as these tools name it: its id, then its name and what to know before choosing it. */
const modelWords = ({ id, name, note }: Pick<ShellModel, "id" | "name" | "note">) => {
  const more = [...(name === id ? [] : [name]), ...(note === undefined ? [] : [note])];
  return more.length === 0 ? id : `${id} (${more.join("; ")})`;
};

/**
 * What a subscription's models are, in a sentence: the agent's own choice first where a turn can
 * run on it (`runsWithoutModel`), never where the agent needs one chosen.
 */
function modelsSentence(agent: BotAgent, models: readonly ShellModel[]): string {
  const own = runsWithoutModel(agent) ? [`${OWN_CHOICE} (${AGENT_NAMES[agent]} picks)`] : [];
  if (models.length > 0) return `Models: ${[...own, ...models.map(modelWords)].join(", ")}.`;
  return own.length === 0 ? "Models: none listed." : `Models: ${own[0]} only; it listed no others.`;
}

/** How a subscription's sign-in stands, as its last look found it. */
function signInWords(state: string | undefined, plan: string | undefined, refused = false): string {
  if (state === "ready") return plan === undefined ? "signed in" : `signed in (${plan})`;
  if (state === "needs-plan") return "signed in but needs a paid plan";
  if (state === "not-signed-in") return "not signed in";
  if (state === "not-found")
    return refused
      ? "its program is on the bot's computer, but Clawtrate can't start that copy"
      : "its program isn't on the bot's computer";
  return "not checked yet";
}

/** Why no bot is moved to a subscription now, though it is signed in: its folder, or its limit. */
function heldWords({ homeChanged, out }: Pick<ShellSubscription, "homeChanged" | "out">): string {
  if (homeChanged)
    return " Its folder moved or changed, so nothing starts on it: don't move a bot to it.";
  if (out === null) return "";
  const zone = usableTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const until = out.until === null ? "" : ` until ${clockTime(out.until, zone)}`;
  return ` At its usage limit${until}: don't move a bot to it.`;
}

/**
 * Each subscription the bots can run on, with its sign-in, its usage limit while it is at it, its
 * models and the bots on it.
 */
function listed(context: ToolContext, programs: ToolPrograms) {
  const problems: PlaceTarget[] = [];
  const now = new Map(
    context.record.shell((context.now ?? Date.now)()).subscriptions.map((each) => [each.id, each]),
  );
  const { subscriptions, bots } = context.record.view((state) => ({
    subscriptions: state.subscriptions(),
    bots: state.bots().filter((bot) => bot.status === "ready"),
  }));
  // The agents the engine looks at here, as Settings › Providers groups them.
  const shown = subscriptions.filter(
    (each) => isOffered(each.agent) && agentRow(programs, each.agent) !== undefined,
  );
  const lines = shown.map((subscription) => {
    const signIn = programs.signInOf(subscription);
    const held = now.get(subscription.id);
    const row = agentRow(programs, subscription.agent);
    const state = subscription.isDefault ? row?.state : signIn?.state;
    if (held?.homeChanged) problems.push({ place: "confirm-folder", id: subscription.id });
    else if (state === "not-found" || state === "not-signed-in" || row?.doesntStart)
      problems.push(repair(subscription, row?.doesntStart ? "not-found" : state));
    const plan = subscription.isDefault ? row?.plan : signIn?.plan;
    const models = modelsOf(context, programs, subscription);
    const on = bots
      .filter((bot) => bot.subscription === subscription.id)
      .map((bot) => {
        const model = models.find((each) => each.id === bot.model);
        const which =
          bot.model === null
            ? `${AGENT_NAMES[subscription.agent]} picks`
            : (model?.name ?? bot.model);
        return `${bot.name} (${which})`;
      });
    return (
      `- ${subscriptionName(subscription)}, agent ${AGENT_NAMES[subscription.agent]}, ` +
      `id ${subscription.id}: ` +
      `${row?.doesntStart ? DOESNT_START : signInWords(state, plan, row?.launcherRefused)}.${held === undefined ? "" : heldWords(held)} ` +
      `${modelsSentence(subscription.agent, models)} ` +
      `Bots on it: ${on.length === 0 ? "none" : on.join(", ")}.`
    );
  });
  const text = lines.join("\n");
  if (!problems.length) return text;
  const setting: PlaceTarget = problems.length === 1 ? problems[0]! : { place: "subscriptions" };
  return { text, setting };
}

export const listSubscriptions = defineTool({
  name: "list_subscriptions",
  description:
    "Checks the agents' programs and lists the subscriptions the bots can run on. " +
    "For each one it gives the agent, name and id, whether it is signed " +
    "in, whether it is at its usage limit, the models it offers (each model's id, then its name " +
    "and, for some, what the person should know before it is chosen: say so when you suggest it) " +
    "and the bots on it with their models. Use its ids with set_bot_model and refresh_models.",
  input: {},
  async run(_input, context) {
    const programs = need(context);
    await called(programs, "agents.look", {}, context.signal);
    return listed(context, programs);
  },
});

/**
 * That the calling task, one of `bot`'s, keeps a model or effort of its own over the bot's
 * (`choiceFor` in `turns/runner.ts`), or nothing.
 */
function keptHere(context: ToolContext, programs: ToolPrograms, bot: BotRow): string {
  const { task, subscription } = context.record.view((state) => ({
    task: state.task(context.taskId),
    subscription: state.subscription(bot.subscription),
  }));
  if (task?.botId !== bot.id) return "";
  const { model, effort } = task;
  const listed = subscription ? modelsOf(context, programs, subscription) : [];
  const own = [
    ...(model === null
      ? []
      : [
          `its own model, ${modelWords(listed.find((each) => each.id === model) ?? { id: model, name: model })}`,
        ]),
    ...(effort === null ? [] : [`its own effort, ${levelName(effort)}`]),
  ];
  if (own.length === 0) return "";
  return ` This task has ${own.join(", and ")}, which it keeps: ${bot.name}'s holds in its other tasks and new ones.`;
}

/**
 * The write `set_bot_model` makes and the bot it moves, or what it sets for this chat alone; that it
 * would change nothing; or why it is refused. It only reads.
 */
function moveOf(
  input: {
    bot?: string | undefined;
    subscription: string;
    model: string;
    only_this_chat?: boolean | undefined;
  },
  context: ToolContext,
):
  | { refused: string; refusedDetail?: Payload }
  | { unchanged: string }
  | { chat: ChatModel }
  | { row: BotRow; payload: Record<string, unknown> } {
  if (context.programs === undefined) return { refused: SUBSCRIPTION_REFUSALS.noPrograms };
  const programs = context.programs;
  const refusals = context.elsewhere ? ELSEWHERE_REFUSALS : SUBSCRIPTION_REFUSALS;
  const { bots, to } = context.record.view((state) => ({
    bots: state.bots().filter((each) => each.status !== "removed"),
    to: state.subscription(input.subscription),
  }));
  const row =
    input.bot === undefined
      ? bots.find((each) => each.id === context.botId)
      : botNamed(bots, input.bot);
  if (context.elsewhere && row?.id !== context.botId)
    return { refused: ELSEWHERE_REFUSALS.otherBot };
  if (row === undefined) return { refused: SUBSCRIPTION_REFUSALS.noBot };
  if (row.status !== "ready") return { refused: SUBSCRIPTION_REFUSALS.notReady };
  // There a machine runs only its own sign-in of an agent: never one this engine named.
  if (to === undefined || !isOffered(to.agent) || (context.elsewhere && !to.isDefault))
    return { refused: refusals.noSubscription };
  // A bot that asks first stays on an agent the engine can hold to it (`canAskFirst` in
  // `agents/setup.ts`, as its row says): giving a bot more access is the person's press alone.
  const holds = to.agent === row.agent || agentRow(programs, to.agent)?.canAskFirst === true;
  if (row.permissions === "ask" && !holds)
    return settingRefusal(asksFirstRefusal(row.name), { part: "runs-on", botId: row.id });
  // The agent's own choice only where a turn runs with no model chosen, as a turn checks it.
  if (input.model === OWN_CHOICE && !runsWithoutModel(to.agent))
    return { refused: refusals.noModel };
  const models = modelsOf(context, programs, to);
  const own = models.find((each) => each.isDefault);
  const chosen = input.model === OWN_CHOICE ? null : models.find((each) => each.id === input.model);
  if (chosen === undefined) return { refused: refusals.noModel };
  const model = chosen === null ? null : chosen.id;
  const effort = effortOn(chosen ?? own, row.effort);
  const chat = chatOf(context, row.id);
  /** What the chat has on `model`: an effort of its own only where that model takes it. */
  const inChat = (to: string | null): ChatModel => {
    const kept = chat?.effort ?? null;
    return {
      model: to,
      effort: kept !== null && effortOn(chosen ?? own, kept) === kept ? kept : null,
    };
  };
  const moving = to.id !== row.subscription || to.agent !== row.agent;
  if (input.only_this_chat) {
    if (chat === undefined) return { refused: ONLY_ITS_CHAT };
    if (moving) return { refused: ONLY_ITS_MODELS(row.name) };
    return { chat: inChat(model === row.model ? null : model) };
  }
  // One chosen on another subscription doesn't count as chosen here (`whyNotRunnable`) until it is
  // chosen again.
  const counts = model === null || row.modelSubscription === row.subscription;
  // It takes no effort: one that would change alone is no change asked for.
  if (!moving && model === row.model && counts) {
    // The bot has it already, and the chat it was asked in has another.
    if (chat !== undefined && chat.model !== null && ofPerson(context))
      return { chat: inChat(null) };
    return {
      unchanged: `${row.name} already runs on that: nothing changed.${keptHere(context, programs, row)}`,
    };
  }
  return {
    row,
    payload: {
      botId: row.id,
      ...(moving ? { agent: to.agent, subscription: to.id } : {}),
      model,
      effort,
      by: "bot",
      taskId: context.taskId,
      ...(chat !== undefined && chat.model !== null && ofPerson(context) && { here: true }),
    },
  };
}

const ONLY_ITS_CHAT =
  "Only your own chat can have a model of its own here. Nothing was changed. Leave out bot, or only_this_chat.";
const ONLY_ITS_MODELS = (name: string) =>
  `One chat can use only the models of the subscription ${name} is on. Nothing was changed. To move ${name} there in every chat, leave out only_this_chat.`;

/** The calling chat, when it is one of the bot `botId`. */
const chatOf = ({ record, taskId }: ToolContext, botId: string) =>
  record.view((state) => {
    const task = state.task(taskId);
    return task?.botId === botId ? task : undefined;
  });

/** Whether a person's own message began the run: only then does a chat's own model or effort change. */
export const ofPerson = ({ record, turnId }: ToolContext): boolean =>
  turnId !== undefined && record.view((state) => personBegan(state, state.turn(turnId)));

/** Sets the calling chat's own model, said in a line with Undo. */
const setChatModel = (context: ToolContext, chat: ChatModel): Promise<string> =>
  changeSetting(
    context,
    "chat-model",
    context.taskId,
    chat,
    "This chat already uses that: nothing changed.",
  );

/**
 * Looks at the subscription `id` before the bot `row` is moved to it, and refuses the move unless the
 * bot can answer there: one call gives one settled answer, and nothing changes without a sign-in.
 */
async function heldToSignIn(
  context: ToolContext,
  programs: ToolPrograms,
  row: BotRow,
  id: string,
): Promise<void> {
  const subscription = context.record.view((state) => state.subscription(id));
  if (subscription === undefined) return refuse(SUBSCRIPTION_REFUSALS.noSubscription);
  const { agent, isDefault } = subscription;
  const payload = isDefault ? {} : { subscription: id };
  await called(programs, "agents.look", payload, context.signal);
  if (context.signal.aborted) return refuse(STOPPED);
  const program = agentRow(programs, agent);
  const state = isDefault ? program?.state : programs.signInOf(subscription)?.state;
  const broken = program?.doesntStart === true;
  if (state === "ready" && !broken) return;
  if ((state === undefined || state === "unchecked") && !broken)
    return refuse(SUBSCRIPTION_REFUSALS.lookFailed);
  const name = subscriptionName(subscription);
  const away = signInPlace(programs, agent, "");
  const why =
    state === "not-found" || broken
      ? (cantStart(program) ?? `${AGENT_NAMES[agent]} isn't installed on the bot's computer`)
      : state === "needs-plan"
        ? `${name} needs a paid plan`
        : `${name} isn't signed in${away && `: ${away}`}`;
  return refuse(
    settingRefusal(
      `${why}. Nothing was changed: ${row.name} stays where it is. ${SAY_SHORT}`,
      repair(subscription, broken ? "not-found" : state),
    ),
  );
}

const SAY_SHORT = "Tell the person in one short sentence.";

export const setBotModel = defineTool({
  name: "set_bot_model",
  description:
    'Changes the model you or another bot run on, for "use opus", "switch to a cheaper model", ' +
    '"use something smarter" or "move to my work account": another model, subscription or agent, as ' +
    "a bot's settings do. Asked about yourself, it changes you in every chat, this one too; with " +
    'only_this_chat, for "only in this chat" or "just here", it changes this chat alone. ' +
    "The choices are fixed, from list_subscriptions: the " +
    "subscription's id (an agent's own is that agent's id, such as claude or codex) and one of " +
    `its model ids, or ${OWN_CHOICE} for the agent's own choice where list_subscriptions offers ` +
    "it. Its effort stays when the new model takes it. A bot that asks before changes isn't moved " +
    "to an agent that can't be held to it: only the person can do that. The task shows a line " +
    "saying what changed, and the person can undo it. Choosing again what the bot is set to " +
    "already, where that choice no longer counted, adds no line. " +
    "Another task that has its own model or effort keeps it, unless the agent changes. " +
    "Before a move to another subscription it looks whether that one is signed in: if it isn't, " +
    "nothing changes. It returns what the bot runs on now, or why it was refused.",
  input: {
    bot: z
      .string()
      .optional()
      .describe("The bot to move, by its name or id; leave it out for yourself."),
    subscription: z.string().describe("The subscription's id, from list_subscriptions."),
    model: z
      .string()
      .describe(`A model id from that subscription's list, or ${OWN_CHOICE} where it is offered.`),
    only_this_chat: z
      .boolean()
      .optional()
      .describe("true only when the person wants it in this chat alone. Leave it out otherwise."),
  },
  refusal(input, context) {
    const move = moveOf(input, context);
    if ("refused" in move) return move.refusedDetail ? refuse(move) : move.refused;
    if ("chat" in move) {
      const { botId, taskId, turnId } = context;
      const change = { botId, taskId, turnId, setting: "chat-model", of: taskId, to: move.chat };
      return context.refusal("setting.change.bot", change);
    }
    return "payload" in move ? context.refusal("bot.update", move.payload) : undefined;
  },
  // Another model on the same subscription goes at once, with Undo, unless it can cost money.
  mustAsk(input, context) {
    const move = moveOf(input, context);
    if (!("payload" in move)) return false;
    if (!context.elsewhere && context.record.view((s) => billedByUse(s, input.subscription)))
      return true;
    return context.checks?.asks(context) === true && "subscription" in move.payload;
  },
  async run(input, context) {
    const programs = need(context);
    const refusals = context.elsewhere ? ELSEWHERE_REFUSALS : SUBSCRIPTION_REFUSALS;
    let move = moveOf(input, context);
    // On another computer the machine's own sign-in runs the bot, never this engine's.
    if ("payload" in move && "subscription" in move.payload && !context.elsewhere) {
      await heldToSignIn(context, programs, move.row, input.subscription);
      // The record may have changed while it looked, and the look may have listed other models.
      move = moveOf(input, context);
    }
    if ("refused" in move) return refuse(move);
    if ("unchanged" in move) return move.unchanged;
    if ("chat" in move) return setChatModel(context, move.chat);
    // The one write the bot's settings send: a move names the agent and subscription with it.
    const { row } = move;
    const own = context.record.view((state) => state.tasksOnTheirOwn(row.id).length);
    const result = context.commit("bot.update", move.payload);
    if (result.receipt.status === "refused") throw receiptRefusal(result.receipt);
    context.checks?.repaired(context, (bot) => bot.id === row.id);
    // Read back from the record, and the subscription's sign-in as its last look found it.
    const now = context.record.view((state) => {
      const bot = state.bot(row.id);
      return bot && { bot, subscription: state.subscription(bot.subscription) };
    });
    if (now?.subscription === undefined) return refuse(refusals.noSubscription);
    const { bot, subscription } = now;
    const runs =
      bot.model === null
        ? `the model ${AGENT_NAMES[subscription.agent]} picks`
        : (modelsOf(context, programs, subscription).find((each) => each.id === bot.model)?.name ??
          bot.model);
    const name = subscriptionName(subscription);
    const moved = bot.subscription !== row.subscription;
    const effort =
      row.effort === null || bot.effort === row.effort
        ? ""
        : ` How hard it thinks is now ${bot.effort === null ? "the model's own" : levelName(bot.effort)}: this model has no ${levelName(row.effort)}.`;
    const back =
      own === 0 || bot.agent === row.agent
        ? ""
        : ` ${own === 1 ? "1 chat" : `${own} chats`} had a model or effort of ${own === 1 ? "its" : "their"} own and now ${own === 1 ? "uses" : "use"} ${bot.name}'s.`;
    const here =
      move.payload.here === true ? " This chat had its own model and uses it too now." : "";
    const runsOn =
      `${bot.name} now ${moved ? `runs on ${name}, with` : "uses"} ${runs}.` +
      `${effort}${here}${back}${keptHere(context, programs, bot)}`;
    if (context.elsewhere) return runsOn;
    const program = agentRow(programs, subscription.agent);
    const signIn = subscription.isDefault ? program?.state : programs.signInOf(subscription)?.state;
    const cant = cantStart(program);
    if (signIn === "not-found" || program?.doesntStart)
      return {
        text:
          cant === undefined
            ? `${runsOn} ${bot.name} can't answer because ${AGENT_NAMES[subscription.agent]} isn't installed on the bot's computer.`
            : `${runsOn} ${bot.name} can't answer. ${cant}.`,
        setting: repair(subscription, "not-found"),
      };
    if (signIn === "needs-plan") return `${runsOn} ${name} is ${signInWords(signIn, undefined)}.`;
    // Signed in, or not looked at yet, which says nothing against it.
    if (signIn !== "not-signed-in") return `${runsOn} ${SAY_SHORT}`;
    const how = opensSignIn(context, programs, subscription)
      ? "it is signed in: open its sign-in page with sign_in_agent."
      : `${signInPlace(programs, subscription.agent)}.`;
    return {
      text: `${runsOn} ${name} is ${signInWords(signIn, undefined)}, so ${bot.name} can't answer until ${how}`,
      setting: repair(subscription),
    };
  },
});

/**
 * set_bot_model as a session on another computer has it: the bot moves only itself, and nothing
 * names list_subscriptions or refresh_models, which it doesn't have (#2531).
 */
export const setOwnModel: Tool = {
  ...setBotModel,
  description:
    'Changes the model you run on, for "use opus" or "switch to a cheaper model": another model or ' +
    "agent, as your settings do, in every chat, this one too; with only_this_chat, for " +
    '"only in this chat", in this chat alone. ' +
    "On another computer it changes only you. The subscription is an agent's " +
    "own, named by that agent's id, such as claude or codex, and the model one of its model ids, " +
    `or ${OWN_CHOICE} for the agent's own choice where it has one. Your effort stays when the new ` +
    "model takes it. A bot that asks before changes isn't moved to an agent that can't be held to " +
    "it: only the person can do that. The task shows a line saying what changed, and the person " +
    "can undo it. Then it reads you back and returns what you run on now, or why it was refused.",
  input: {
    bot: z
      .string()
      .optional()
      .describe("Leave it out: on another computer you move only yourself."),
    subscription: z.string().describe("An agent's id, such as claude or codex."),
    model: z
      .string()
      .describe(`A model id of that agent, or ${OWN_CHOICE} for the agent's own choice.`),
    only_this_chat: setBotModel.input.only_this_chat!,
  },
};

export const refreshModels = defineTool({
  name: "refresh_models",
  description:
    "Reads a subscription's models again, as Refresh in a model menu does: the agent's program " +
    "is looked at afresh and lists them. Returns the models this look found and which are new " +
    "or gone, or that it isn't signed in or didn't list them. A look that fails changes nothing. " +
    "The task shows a line once they are read.",
  input: {
    subscription: z.string().describe("The subscription's id, from list_subscriptions."),
  },
  async run(input, context) {
    const programs = need(context);
    const subscription = context.record.view((state) => state.subscription(input.subscription));
    if (subscription === undefined || !isOffered(subscription.agent))
      return refuse(SUBSCRIPTION_REFUSALS.noSubscription);
    const before = ownListed(context, programs, subscription) ?? [];
    // An agent's own is looked at with the agents; a named one on its own folder, as Providers does.
    const look = (await called(
      programs,
      "agents.look",
      subscription.isDefault ? { fresh: true } : { subscription: subscription.id, fresh: true },
      context.signal,
      () =>
        context.record.view((state) => state.subscription(subscription.id)?.homeChanged)
          ? { place: "confirm-folder", id: subscription.id }
          : undefined,
    )) as { agents: readonly ShellAgent[] } | SubscriptionLook;
    // Only what this look found: its own row, never one an earlier look left.
    const found =
      "agents" in look ? look.agents.find((each) => each.agent === subscription.agent) : look;
    const program = agentRow(programs, subscription.agent);
    if (found === undefined || (found.checkFailed !== undefined && !program?.doesntStart))
      return refuse(SUBSCRIPTION_REFUSALS.lookFailed);
    const name = subscriptionName(subscription);
    const cant = program?.doesntStart
      ? brokenCopy(subscription.agent)
      : found.launcherRefused && refusedCopy(subscription.agent);
    if (found.state === "not-found" || program?.doesntStart)
      return {
        text: `${cant || `${AGENT_NAMES[subscription.agent]} isn't installed on the bot's computer`}. Nothing changed.`,
        setting: repair(subscription, "not-found"),
      };
    if (found.state !== "ready" && found.state !== "needs-plan") {
      return {
        text: `${name} is ${signInWords(found.state, undefined)}, so it lists no models. Nothing changed.`,
        setting: repair(subscription),
      };
    }
    // Signed in, but its program gave no list this time, which is not an empty one.
    if (!found.modelsListed) {
      return `${name} is signed in, but it didn't list its models just now. Nothing changed.`;
    }
    const after = found.models;
    const had = new Set(before.map((each) => each.id));
    const has = new Set(after.map((each) => each.id));
    const added = after.filter((each) => !had.has(each.id)).map(modelWords);
    const gone = before.filter((each) => !has.has(each.id)).map(modelWords);
    context.commit("subscription.checked", {
      taskId: context.taskId,
      subscriptionId: subscription.id,
      check: "models",
      // The line counts what this reply lists.
      models: after.length,
    });
    return (
      `${name} is signed in. ${modelsSentence(subscription.agent, after)} ` +
      `New: ${added.length === 0 ? "none" : added.join(", ")}. ` +
      `Gone: ${gone.length === 0 ? "none" : gone.join(", ")}.`
    );
  },
});

export const addSubscription = defineTool({
  name: "add_subscription",
  description:
    "Adds a named subscription of claude (Claude Code) or codex (Codex), such as a work account " +
    "beside the person's own. Clawtrate " +
    "makes a new, empty folder for its sign-in. Use it only when the person asks for one, once a " +
    "turn, in a turn their own message started. It isn't signed in yet: its answer says whether " +
    "to open its sign-in page with sign_in_agent in the same turn or leave it to the person. " +
    "It moves no bot and doesn't change where new bots " +
    "start; once it is signed in, set_bot_model " +
    "moves a bot onto it. The task shows a line saying you added it, and the person can undo it " +
    "until it is signed in or a bot runs on it. Returns its name and id once it is added, or why " +
    "it was refused.",
  input: {
    agent: z.enum(["claude", "codex"]).describe("The agent it is for: claude or codex."),
    name: z
      .string()
      .describe(
        "Its name, as the person gave it, such as Work: one line, at most 60 characters, not " +
          "another subscription of that agent's.",
      ),
  },
  refusal({ agent, name }, context) {
    const { programs, botId, taskId, turnId } = context;
    if (context.elsewhere) return ADD_TOOL_REFUSALS.elsewhere;
    if (programs === undefined) return SUBSCRIPTION_REFUSALS.noPrograms;
    // Only what no look changes: one not on this computer may be there by the look `run` makes.
    const row = agentRow(programs, agent);
    const seen = row !== undefined && row.state !== "unchecked" && row.state !== "not-found";
    if (seen && !row.canSignIn)
      return refuse(
        settingRefusal(ADD_TOOL_REFUSALS.noSignIn(agent), { place: "agent", id: row.agent }),
      );
    const reason = context.record.view((state) =>
      botAddRefusal(state, { botId, taskId, turnId, agent, name }),
    );
    return typeof reason === "object" ? refuse(reason) : reason;
  },
  async run(input, context) {
    if (context.elsewhere) return refuse(ADD_TOOL_REFUSALS.elsewhere);
    const programs = need(context);
    const { agent } = input;
    // The same look the agents' rows come from, so what it can do here is as it is now.
    await called(programs, "agents.look", {}, context.signal);
    const row = agentRow(programs, agent);
    if (row === undefined || row.state === "not-found")
      return refuse(
        settingRefusal(ADD_TOOL_REFUSALS.notHere(agent, row?.launcherRefused), {
          place: "agent",
          id: agent,
        }),
      );
    // Never one that would end at signed out with no way on: as Settings offers it.
    if (!row.canSignIn)
      return refuse(
        settingRefusal(ADD_TOOL_REFUSALS.noSignIn(agent), { place: "agent", id: row.agent }),
      );
    const result = context.commit("subscription.add.bot", {
      botId: context.botId,
      taskId: context.taskId,
      turnId: context.turnId,
      agent,
      name: input.name,
    });
    if (result.receipt.status === "refused") throw receiptRefusal(result.receipt);
    const made = result.events.find((event) => event.kind === "subscription.added")?.payload
      .subscription as { id: string } | undefined;
    // Read back from the record.
    const added =
      made === undefined ? undefined : context.record.view((state) => state.subscription(made.id));
    if (added === undefined) return refuse(SUBSCRIPTION_REFUSALS.noSubscription);
    const signIn = opensSignIn(context, programs, added)
      ? `open its sign-in page now with sign_in_agent, agent ${added.agent} and subscription ${added.id}`
      : signInPlace(programs, added.agent, "the person can press Sign in beside it if shown");
    return {
      setting: repair(added),
      text:
        `Added ${subscriptionName(added)}, id ${added.id}, in a new, empty folder Clawtrate made ` +
        `for it. It isn't signed in yet: ${signIn}. No bot runs on it.`,
    };
  },
});

/** The tools of Settings and Computers, each an action there makes (`test/settings-parity.json`). */
export const SETTINGS_TOOLS: readonly Tool[] = [
  listSubscriptions,
  setBotModel,
  refreshModels,
  addSubscription,
];
