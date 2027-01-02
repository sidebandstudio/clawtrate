// The tools a bot changes its own effort and fast mode with (#3873), and lowers its daily run limit
// with (#4319) and sets or lowers its weekly limit in tokens (#4659), each with the write its
// settings make (`bots/run-settings.ts`), said in a line with Undo, then read back. Each changes only
// the bot itself, effort and fast mode from its next run. `set_fast_mode` also makes the bot quicker
// for a person who names nothing, and never turns fast mode on for that without their press.
import { levelName } from "@clawtrate/agents";
import { z } from "zod";
import type { BotRow } from "../bots/record.ts";
import { modelOf, WEEK_TOKENS_REFUSED, weekLimitText } from "../bots/run-settings.ts";
import { effortOn } from "../agents/models.ts";
import { modelsFor } from "../bots/effort.ts";
import { ownZone } from "../situation.ts";
import { dayOf } from "../turns/run-limit.ts";
import type { Task } from "../types.ts";
import {
  countsTokens,
  holding,
  isWeekLimitAsked,
  tokensText,
  weekOf,
  type KeptWeekLimit,
} from "../turns/week-limit.ts";
import {
  isOffered,
  MODEL_TEXT_MAX_CHARS,
  RUNS_A_DAY_MAX,
  WEEK_TOKENS_MAX,
  WEEK_TOKENS_MIN,
  type BotWeek,
} from "../wire/frames.ts";
import { OTHER_BOT, otherBot } from "./asked-bots.ts";
import { changeSetting, runAsks } from "./change-setting.ts";
import { mayReadUse } from "./read-usage.ts";
import { ofPerson } from "./subscriptions.ts";
import {
  defineTool,
  refuse,
  receiptRefusal,
  ToolRefusal,
  type Tool,
  type ToolContext,
  type ToolResult,
} from "./tool.ts";

const NOT_READY = "Your settings can't be changed now. Nothing was changed.";
const NOT_ASKED =
  "You can change this only when the person asks you to in the chat. Nothing was changed.";
const NOT_SAVED = "Your settings could not be saved. Nothing was changed.";
/** When a change takes hold: a run keeps the effort and speed it started with. */
const NEXT_RUN = "It holds from your next run; this one keeps what it started with.";

/** The level `asked` names from `now`, the one that runs: itself, or one up or down in `offered`. */
function levelFrom(asked: string, offered: readonly string[], now: string | null, whose = "Your") {
  if (asked !== "higher" && asked !== "lower") return { level: asked };
  const at = now === null ? -1 : offered.indexOf(now);
  const level = at < 0 ? undefined : offered[at + (asked === "higher" ? 1 : -1)];
  if (level !== undefined) return { level };
  const end = asked === "higher" ? "highest" : "lowest";
  const model = `${whose === "Your" ? "your" : "its"} model`;
  return {
    unchanged: `${whose} effort is already ${now === null ? `${model}'s own` : levelName(now)}, the ${end} ${model} offers. Nothing was changed.`,
  };
}

/**
 * What the calling chat has with its own effort changed to `asked`, where it has one and the person
 * asked there: the bot's would change nothing in it. Undefined in any other chat or run.
 */
function chatEffort(asked: string, context: ToolContext) {
  const { bot, task } = own(context);
  if (task.effort === null || !ofPerson(context)) return undefined;
  const model = context.record.view((state) =>
    modelOf(state, { ...bot, model: task.model ?? bot.model }),
  );
  const offered = model?.efforts ?? [];
  if (offered.length === 0)
    return {
      unchanged: "This chat's model doesn't offer a choice of effort. Nothing was changed.",
    };
  const found = levelFrom(asked, offered, effortOn(model, task.effort));
  if (found.level === undefined) return { unchanged: found.unchanged };
  if (!offered.includes(found.level))
    return refuse(
      `This chat's model doesn't offer that effort. It offers: ${offered.map(levelWithId).join(", ")}. Nothing was changed.`,
    );
  return { to: { model: task.model, effort: found.level } };
}

/**
 * The bot, its model as its list has it, whether the other computer it works on has sent that list,
 * and the calling task: refused unless it is ready.
 */
function own(context: ToolContext) {
  const found = context.record.view((state) => {
    const bot = state.bot(context.botId);
    const task = state.task(context.taskId);
    const there = bot && bot.worksOn !== null && state.modelsThere(bot.worksOn, bot.agent);
    return bot && task && { bot, task, model: modelOf(state, bot), saidThere: Boolean(there) };
  });
  if (found?.bot.status !== "ready" || !isOffered(found.bot.agent)) return refuse(NOT_READY);
  return found;
}

/** What a change of another bot's effort to `asked` is, or what to say when it changes nothing. */
function otherEffort(asked: string, bot: BotRow, context: ToolContext) {
  const model = context.record.view((state) => modelOf(state, bot));
  const offered = model?.efforts ?? [];
  if (offered.length === 0)
    return refuse(`${bot.name}'s model doesn't offer a choice of effort. Nothing was changed.`);
  const now = effortOn(model, bot.effort);
  const found = levelFrom(asked, offered, now, `${bot.name}'s`);
  if (found.level === undefined) return { unchanged: found.unchanged };
  if (!offered.includes(found.level))
    return refuse(
      `${bot.name}'s model doesn't offer that effort. It offers: ${offered.map(levelWithId).join(", ")}. Nothing was changed.`,
    );
  return now === found.level
    ? { unchanged: `${bot.name}'s effort is already ${levelName(now!)}. Nothing was changed.` }
    : { level: found.level };
}

/** A level by the name the person's menu has, and the id `set_effort` takes where that is another. */
const levelWithId = (level: string): string =>
  levelName(level).toLowerCase() === level ? levelName(level) : `${levelName(level)} (${level})`;

/** Commits the bot's own change, or refuses in the engine's words. */
function commit(context: ToolContext, payload: Record<string, unknown>) {
  const { botId, taskId } = context;
  const result = context.commit("bot.run-setting.change", { botId, taskId, ...payload });
  if (result.receipt.status === "refused") throw receiptRefusal(result.receipt, NOT_SAVED);
  return result;
}

/**
 * What a change of the bot's effort to `effort` is made from, or what to say when it would change
 * nothing; refused when it can't be made. It only reads.
 */
function effortChange(asked: string, context: ToolContext) {
  const { bot, task, model } = own(context);
  const offered = model?.efforts ?? [];
  // A level its model dropped is still what its runs are sent (`choiceFor` in `turns/runner.ts`),
  // whatever the effort menu shows.
  const dropped = model && bot.effort !== null && !offered.includes(bot.effort);
  const shown = effortOn(model, null);
  // A task's own effort is its turns', over the bot's (`choiceFor`).
  const kept =
    task.effort === null
      ? ""
      : `This task has its own effort, ${levelName(task.effort)}, which it keeps`;
  const still = dropped
    ? ` Your effort is still ${levelName(bot.effort!)}, which your model doesn't offer: your runs are sent it` +
      `${shown === null ? "" : `, though your settings show ${levelName(shown)}`}.${kept && ` ${kept}.`}`
    : "";
  if (offered.length === 0) {
    return refuse(`Your model doesn't offer a choice of effort. Nothing was changed.${still}`);
  }
  const found = levelFrom(asked, offered, effortOn(model, bot.effort));
  if (found.level === undefined) return { unchanged: found.unchanged };
  const effort = found.level;
  if (!offered.includes(effort)) {
    return refuse(
      `Your model doesn't offer that effort. It offers: ${offered.map(levelWithId).join(", ")}. Nothing was changed.${still}`,
    );
  }
  if (bot.effort === effort) {
    return { unchanged: `Your effort is already ${levelName(effort)}. Nothing was changed.` };
  }
  if (bot.effort === null && shown === effort) {
    return {
      unchanged:
        "None of your model's levels is set for you, so it uses its own, which your settings show " +
        `as ${levelName(effort)}. Nothing was changed.`,
    };
  }
  return { bot, effort, dropped, shown, kept };
}

export const setEffort = defineTool({
  name: "set_effort",
  description:
    "Changes your own effort, how hard you think, as the effort menu in your settings does, or " +
    'another bot\'s, as in "make Otto think harder", with that one as bot. Call ' +
    'it at once with higher for "think harder" or "think more", and with lower for "think less" or ' +
    '"don\'t overthink": that is one level from what runs now, whatever it is set to. Or name a ' +
    "level your model offers. Higher uses more tokens. The task shows a line saying " +
    "you changed it, and the person can undo it. It holds from your next run. In a task that has " +
    "its own effort, the person's own message changes that one. Returns your effort as it is saved now, read " +
    "back after the change, or why nothing was changed.",
  input: {
    effort: z
      .string()
      .max(MODEL_TEXT_MAX_CHARS)
      .describe(
        "higher or lower for one level up or down, or a level your model offers, such as medium.",
      ),
    bot: OTHER_BOT,
  },
  refusal({ effort: asked, bot: named }, context) {
    const { botId, taskId, turnId } = context;
    const other = otherBot(context, named);
    if (other !== undefined) {
      const { level: to } = otherEffort(asked, other, context);
      if (to === undefined) return undefined;
      const change = { botId, taskId, turnId, setting: "bot-effort", of: other.id, to };
      return context.refusal("setting.change.bot", change);
    }
    const chat = chatEffort(asked, context);
    if (chat !== undefined) {
      if (chat.to === undefined) return undefined;
      const change = { botId, taskId, turnId, setting: "chat-model", of: taskId, to: chat.to };
      return context.refusal("setting.change.bot", change);
    }
    const change = effortChange(asked, context);
    if ("unchanged" in change) return undefined;
    const payload = { botId, taskId, setting: "effort", effort: change.effort };
    return context.refusal("bot.run-setting.change", payload);
  },
  async run({ effort: asked, bot: named }, context) {
    const other = otherBot(context, named);
    if (other !== undefined) {
      const change = otherEffort(asked, other, context);
      if (change.level === undefined) return change.unchanged;
      const said = await changeSetting(context, "bot-effort", other.id, change.level, "");
      return `${said} It holds from ${other.name}'s next run.`;
    }
    const chat = chatEffort(asked, context);
    if (chat !== undefined) {
      if (chat.to === undefined) return chat.unchanged;
      const already = `This chat's effort is already ${levelName(chat.to.effort)}. Nothing was changed.`;
      return changeSetting(context, "chat-model", context.taskId, chat.to, already);
    }
    const change = effortChange(asked, context);
    if ("unchanged" in change) return change.unchanged;
    const { bot, effort, dropped, shown, kept } = change;
    commit(context, { setting: "effort", effort });
    const now = context.record.view((state) => state.bot(context.botId)?.effort ?? null);
    if (now !== effort)
      return `Your effort is ${now === null ? "not set" : levelName(now)} now, not ${levelName(effort)}.`;
    const here =
      kept === ""
        ? NEXT_RUN
        : `${kept}: the change holds in your other tasks and new ones, from their next run.`;
    const until = dropped
      ? ` Until now your runs were sent ${levelName(bot.effort!)}, which your model doesn't offer` +
        `, though your settings showed ${levelName(shown!)}.`
      : "";
    return `Your effort is now ${levelName(now)}.${until} ${here}`;
  },
});

/**
 * Lowers by one level the effort that runs here, the chat's own or else the bot's, with its line;
 * undefined where there is none lower.
 */
async function oneLower(context: ToolContext): Promise<string | undefined> {
  const { bot, task, model } = own(context);
  const chat = chatEffort("lower", context);
  if (chat !== undefined) {
    if (chat.to === undefined) return undefined;
    await changeSetting(context, "chat-model", context.taskId, chat.to, "");
    return `This chat's effort went down from ${levelName(task.effort!)} to ${levelName(chat.to.effort)}`;
  }
  const offered = model?.efforts ?? [];
  const now = effortOn(model, bot.effort);
  const lower = now === null ? undefined : offered[offered.indexOf(now) - 1];
  if (lower === undefined) return undefined;
  commit(context, { setting: "effort", effort: lower });
  return `Your effort went down from ${levelName(now!)} to ${levelName(lower)}`;
}

const SAY_SHORT = "Tell the person in one short sentence.";

/**
 * Makes the bot quicker for a person who asked for that and named nothing: its effort goes one level
 * down at once. Fast mode costs them more, so where its model's list has it, a card offers it.
 */
async function quicker(context: ToolContext): Promise<string> {
  const { bot, task, model } = own(context);
  if (runAsks(context, "manage", false)) return refuse(NOT_ASKED);
  const lowered = await oneLower(context);
  const shown = " The task shows it with Undo.";
  if (model?.fast !== true || bot.fast || task.fast !== null)
    return lowered === undefined
      ? "You are as quick as you can be made here: no lower effort is offered" +
          `${bot.fast ? ", and fast mode is on" : ""}. Nothing was changed. ${SAY_SHORT}`
      : `${lowered}, from your next run.${shown} ${SAY_SHORT}`;
  try {
    await changeSetting(context, "fast-mode", context.botId, true, "", true);
  } catch (error) {
    if (!(error instanceof ToolRefusal)) throw error;
    if (lowered === undefined) return refuse(error.message);
    // True however it ended: not every end is a no, some had no card, and the person can have
    // turned it on in the settings meanwhile.
    const on = context.record.view((state) => state.bot(context.botId)?.fast);
    return (
      `${lowered}, from your next run.${shown} Fast mode ${on ? "is on" : "stays off"}, and no ` +
      `card for it is open here. Don't offer it again now. ${SAY_SHORT}`
    );
  }
  return (
    (lowered === undefined ? "Fast mode is on" : `${lowered}, and fast mode is on`) +
    `, from your next run.${shown} ${SAY_SHORT}`
  );
}

/** What is said where the bot's own fast mode is `on` already: its task can still run the other way. */
const alreadyFast = (on: boolean, task: Pick<Task, "fast">): string =>
  task.fast === null || task.fast === on
    ? `Fast mode is already ${on ? "on" : "off"}. Nothing was changed.`
    : `Fast mode is already ${on ? "on" : "off"} for you, but this task has its own choice, fast ` +
      `mode ${on ? "off" : "on"}, which it keeps. Nothing was changed. The person can change it ` +
      "in this chat's message box.";

/**
 * Turns the bot's fast mode on, when the person's own message asks for it by name: at once where
 * their plan pays for it, else after a card that says what it costs (`bots/fast-mode.ts`).
 */
async function fastOn(context: ToolContext): Promise<string> {
  const { bot, task, model, saidThere } = own(context);
  // On another computer the list of its program there says whether its model runs fast (`choiceFor`
  // in `turns/runner.ts`). Until that computer has sent one, this engine's list says nothing of it.
  const runsFast = (context.elsewhere === true && !saidThere) || model?.fast === true;
  if (!runsFast) {
    const fast = context.record
      .view((state) => modelsFor(state, bot))
      .flatMap(({ fast: runs, id, name }) => (runs ? [name === id ? id : `${name} (${id})`] : []));
    // Its program may still run that model fast: only what Clawtrate can do is known.
    return refuse(
      "Clawtrate can't turn on fast mode for the model you run on. Nothing was changed." +
        (fast.length === 0
          ? ""
          : ` It can for ${fast.join(", ")}, where fast mode costs more for each reply. If you offer ` +
            "that, say that it costs more: set_bot_model moves you to one, if the person wants."),
    );
  }
  const already = alreadyFast(true, task);
  if (bot.fast) return already;
  const said = await changeSetting(context, "fast-mode", context.botId, true, already);
  const here =
    task.fast === null
      ? NEXT_RUN
      : `This task has its own choice, fast mode ${task.fast ? "on" : "off"}, which it keeps: ` +
        "the change holds in your other tasks and new ones, from their next run.";
  return `${said} ${here}`;
}

export const setFastMode = defineTool({
  name: "set_fast_mode",
  description:
    'Makes you quicker. For "be faster", "answer quicker" or "you\'re slow", call it at once with ' +
    "nothing: your effort goes one level down, and where your model has fast mode a card offers " +
    "that, with what it costs. Fast mode costs the person more, so give on as true only when they " +
    'name it, as in "turn on fast mode": it goes at once where their plan pays for it, and asks on ' +
    'a card where it is billed on top. Off is for "stop using fast mode". Only a message of the ' +
    "person's own makes you quicker. The person can undo each change from its line. It holds from " +
    "your next run, and not in a task that has its own choice. Returns what it is now, or why " +
    "nothing was changed.",
  input: {
    on: z
      .boolean()
      .optional()
      .describe(
        "Leave it out when the person only wants you quicker. true or false only when they name fast mode.",
      ),
  },
  ownCard: true,
  async run({ on }, context) {
    if (on === undefined) return quicker(context);
    if (on) return fastOn(context);
    const { bot, task } = own(context);
    // Off is written whatever the bot's own model: a task with a model of its own takes fast mode
    // from the bot.
    if (!bot.fast) return alreadyFast(false, task);
    commit(context, { setting: "fast" });
    const now = context.record.view((state) => state.bot(context.botId)?.fast);
    if (now !== false) return "Fast mode is still on.";
    const here =
      task.fast === null
        ? NEXT_RUN
        : `This task has its own choice, fast mode ${task.fast ? "on" : "off"}, which it keeps: ` +
          "the change holds in your other tasks and new ones, from their next run.";
    return `Fast mode is off. ${here}`;
  },
});

export const setRunLimit = defineTool({
  name: "set_run_limit",
  description:
    "Changes your own daily run limit, Runs a day in your settings, or sets a first one: only when " +
    "the person asks you to in the chat. At the limit your routines are skipped and other bots " +
    "can't message you until the next day; the person's own messages always run. Lowering it holds " +
    "at once. Raising it or taking it off shows the person a card first, so call it at once and " +
    "don't ask them yourself. The task shows a line " +
    "saying you changed it, and the person can undo it. Returns your limit as it is saved now and " +
    "how many runs you have used today, or why nothing was changed.",
  input: {
    runs_a_day: z
      .number()
      .int()
      .min(0)
      .max(RUNS_A_DAY_MAX)
      .describe("How many runs you may have in a day; 0 to take the limit off."),
  },
  async run({ runs_a_day: runsADay }, context) {
    const { bot } = own(context);
    const { turnId } = context;
    const asked = runsADay === 0 ? null : runsADay;
    if (bot.runsADay === asked) {
      return `Your daily run limit is already ${asked ?? "off"}. Nothing was changed.`;
    }
    if (bot.runsADay !== null && (asked === null || asked > bot.runsADay))
      return changeSetting(context, "run-limit", bot.id, asked, "");
    const at = commit(context, { setting: "runs", runsADay, turnId }).events[0]!.occurredAt;
    const [now, used] = context.record.view((state) => [
      state.bot(context.botId)?.runsADay ?? null,
      state.runsBetween(context.botId, dayOf(at)),
    ]);
    if (now !== runsADay) return `Your daily run limit is ${now ?? "off"} now, not ${runsADay}.`;
    return (
      `Your daily run limit is now ${now}. You have used ${used} today` +
      `${used < now ? "." : ", so routines and other bots can't start you again until tomorrow."}`
    );
  },
});

/**
 * What the bot used in the week before the one of `at`, as its weekly limit counts it, to choose one
 * by; "" when that is less than a limit can be. Rounded up, so a limit of that number would have
 * held it; down where not every run said what it used.
 */
function lastWeek(context: ToolContext, at: number): string {
  if (!mayReadUse(context)) return "";
  const now = weekOf(at).from - 1;
  const read = context.record.readers()["bot.week"]!({ botId: context.botId, now });
  if ("refused" in read) return "";
  const { used, unreported, partly, countedFrom } = read.value as unknown as BotWeek;
  if (used < WEEK_TOKENS_MIN) return "";
  const whole = unreported + partly === 0 && countedFrom === null;
  const step = 10 ** (String(used).length - 2);
  const round = (whole ? Math.ceil : Math.floor)(used / step) * step;
  const tokens = round < 1e6 ? tokensText(round) : `${tokensText(round / 1e6)} million`;
  return (
    `Then say that last week, Monday to Sunday, you used ${whole ? "about" : "at least"} ${tokens} ` +
    "tokens, and ask how many you may use in a week. "
  );
}

/** What the bot says to a limit in money, which there is none of: the nearest one, with its link. */
function noMoneyLimit(bot: BotRow, now: KeptWeekLimit | undefined, last: string): ToolResult {
  const week = countsTokens(bot.agent);
  const nearest = !week
    ? "you can have a limit on runs a day instead"
    : now === undefined
      ? "you can have a weekly limit in tokens instead"
      : `your weekly limit in tokens is the nearest: ${weekLimitText(now)}`;
  return {
    text:
      `Clawtrate has no limit in money. Say so in one sentence, and that ${nearest}. ` +
      (week && now === undefined ? last : "") +
      "Name no sum of money and work none out. Nothing was changed.",
    setting: { part: week ? "week-limit" : "run-limit" },
  };
}

export const setWeekLimit = defineTool({
  name: "set_week_limit",
  description:
    "Sets your own weekly limit in tokens, or changes the one you have: only when the person asks " +
    "you to in the chat. A first one holds every week and pauses new work when it is reached; of " +
    "one you have, only the number changes. Only a person can have it only warn, or hold for one " +
    "week only. A first or a lower one holds at once. Raising it or taking it off shows the person " +
    "a card first, so call it at once and don't ask them yourself. Asked for a limit in money, such " +
    'as "don\'t spend more than 5 dollars a day", call it with no tokens: it says what there is ' +
    "instead. Never work out tokens from a sum of money. The task shows a line saying " +
    "you changed it, and the person can undo it. Returns your limit as it is saved now, what you " +
    "have used this week and when the week ends, or why nothing was changed.",
  input: {
    // Its range is checked with the change, which refuses it in the words the person's dialog has.
    tokens: z
      .number()
      .optional()
      .describe(
        `How many tokens you may use in a week, from ${WEEK_TOKENS_MIN} to ${WEEK_TOKENS_MAX}: ` +
          "0 to take the limit off. Leave it out only when the person named a sum of money.",
      ),
  },
  async run({ tokens }, context) {
    const { bot } = own(context);
    const { botId, turnId } = context;
    const at = (context.now ?? Date.now)();
    if (tokens === undefined) return noMoneyLimit(bot, holding(bot, at), lastWeek(context, at));
    const held = holding(bot, at);
    if (held !== undefined && (tokens === 0 || tokens > held.tokens)) {
      const to = tokens === 0 ? null : { ...held, tokens };
      if (to !== null && !isWeekLimitAsked({ tokens, pause: true, once: false }))
        return refuse(WEEK_TOKENS_REFUSED.refused);
      return changeSetting(context, "week-limit", botId, to, "");
    }
    const [changed] = commit(context, { setting: "week", tokens, turnId }).events;
    if (changed === undefined) {
      const kept = context.record.view((state) => state.bot(botId)?.weekLimit);
      const now =
        tokens === 0 || !kept
          ? "You have no weekly limit"
          : `Your weekly limit is already ${weekLimitText(kept)}`;
      return `${now}. Nothing was changed.`;
    }
    const week = context.record.readers()["bot.week"]!({ botId, now: changed.occurredAt });
    if ("refused" in week) return refuse(week.refused);
    const { limit, used, reached, unreported, partly, countedFrom, resetsAt } =
      week.value as unknown as BotWeek;
    if (limit === null) return "You have no weekly limit now.";
    const atLeast = unreported + partly > 0 || countedFrom !== null ? "at least " : "";
    const ends = new Date(resetsAt).toLocaleString("en-US", {
      timeZone: ownZone(),
      weekday: "long",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
    return (
      `Your weekly limit is now ${weekLimitText({ until: null, ...limit })}. You have used ` +
      `${atLeast}${tokensText(used)} tokens this week, which ends ${ends}. ` +
      (!reached
        ? "This run is counted once it ends."
        : limit.pause
          ? "That reaches the limit, so new work pauses now. This run still finishes."
          : "That reaches the limit, which is only a warning, so you can go on.")
    );
  },
});

/** The tools of a bot's own effort, fast mode and limits, each an action of its settings. */
export const RUN_SETTING_TOOLS: readonly Tool[] = [
  setEffort,
  setFastMode,
  setRunLimit,
  setWeekLimit,
];
