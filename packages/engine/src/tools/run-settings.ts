// The tools a bot changes its own effort and fast mode with (#3873), and lowers its daily run limit
// with (#4319) and sets or lowers its weekly limit in tokens (#4659), each with the write its
// settings make (`bots/run-settings.ts`), said in a line with Undo, then read back. Each changes only
// the bot itself, effort and fast mode from its next run. `set_fast_mode` turns fast mode on only for
// the person's own message (`bots/fast-mode.ts`), as it costs them more.
import { z } from "zod";
import { modelOf, ONLY_LOWER, weekLimitText } from "../bots/run-settings.ts";
import { effortOn } from "../agents/models.ts";
import { modelsFor } from "../bots/effort.ts";
import { ownZone } from "../situation.ts";
import { dayOf } from "../turns/run-limit.ts";
import { tokensText } from "../turns/week-limit.ts";
import {
  isOffered,
  MODEL_TEXT_MAX_CHARS,
  RUNS_A_DAY_MAX,
  WEEK_TOKENS_MAX,
  WEEK_TOKENS_MIN,
  type BotWeek,
} from "../wire/frames.ts";
import { changeSetting, runAsks } from "./change-setting.ts";
import { defineTool, refuse, receiptRefusal, type Tool, type ToolContext } from "./tool.ts";

const NOT_READY = "Your settings can't be changed now. Nothing was changed.";
const NOT_SAVED = "Your settings could not be saved. Nothing was changed.";
/** When a change takes hold: a run keeps the effort and speed it started with. */
const NEXT_RUN = "It holds from your next run; this one keeps what it started with.";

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
function effortChange(effort: string, context: ToolContext) {
  const { bot, task, model } = own(context);
  const offered = model?.efforts ?? [];
  // A level its model dropped is still what its runs are sent (`choiceFor` in `turns/runner.ts`),
  // whatever the effort menu shows.
  const dropped = model && bot.effort !== null && !offered.includes(bot.effort);
  const shown = effortOn(model, null);
  // A task's own effort is its turns', over the bot's (`choiceFor`).
  const kept =
    task.effort === null ? "" : `This task has its own effort, ${task.effort}, which it keeps`;
  const still = dropped
    ? ` Your effort is still ${bot.effort}, which your model doesn't offer: your runs are sent it` +
      `${shown === null ? "" : `, though your settings show ${shown}`}.${kept && ` ${kept}.`}`
    : "";
  if (offered.length === 0) {
    return refuse(`Your model doesn't offer a choice of effort. Nothing was changed.${still}`);
  }
  if (!offered.includes(effort)) {
    return refuse(
      `Your model doesn't offer that effort. It offers: ${offered.join(", ")}. Nothing was changed.${still}`,
    );
  }
  if (bot.effort === effort) {
    return { unchanged: `Your effort is already ${effort}. Nothing was changed.` };
  }
  if (bot.effort === null && shown === effort) {
    return {
      unchanged:
        "None of your model's levels is set for you, so it uses its own, which your settings show " +
        `as ${effort}. Nothing was changed.`,
    };
  }
  return { bot, dropped, shown, kept };
}

export const setEffort = defineTool({
  name: "set_effort",
  description:
    "Changes your own effort, how hard you think, as the effort menu in your settings does: up " +
    "or down, to one of the levels your model offers. Higher uses the person's plan faster. The " +
    "task shows a line saying you changed it, and the person can undo it. It holds from your next " +
    "run, and not in a task that has its own effort. Returns your effort as it is saved now, read " +
    "back after the change, or why nothing was changed.",
  input: {
    effort: z
      .string()
      .max(MODEL_TEXT_MAX_CHARS)
      .describe("One of the levels your model offers, such as low, medium or high."),
  },
  refusal({ effort }, context) {
    if ("unchanged" in effortChange(effort, context)) return undefined;
    const { botId, taskId } = context;
    const payload = { botId, taskId, setting: "effort", effort };
    return context.refusal("bot.run-setting.change", payload);
  },
  run({ effort }, context) {
    const change = effortChange(effort, context);
    if ("unchanged" in change) return change.unchanged;
    const { bot, dropped, shown, kept } = change;
    commit(context, { setting: "effort", effort });
    const now = context.record.view((state) => state.bot(context.botId)?.effort ?? null);
    if (now !== effort) return `Your effort is ${now ?? "not set"} now, not ${effort}.`;
    const here =
      kept === ""
        ? NEXT_RUN
        : `${kept}: the change holds in your other tasks and new ones, from their next run.`;
    const until = dropped
      ? ` Until now your runs were sent ${bot.effort}, which your model doesn't offer` +
        `, though your settings showed ${shown}.`
      : "";
    return `Your effort is now ${now}.${until} ${here}`;
  },
});

/**
 * Makes a bot whose model has no fast mode quicker in the same call, when the person's own message
 * asks for it: its effort goes one level down, said in a line with Undo. Undefined when that can't
 * be, with nothing changed: no lower level, or a chat with its own effort, which would keep it.
 */
function quicker(context: ToolContext): string | undefined {
  const { bot, task, model } = own(context);
  const offered = model?.efforts ?? [];
  const now = effortOn(model, bot.effort);
  const lower = now === null ? undefined : offered[offered.indexOf(now) - 1];
  if (lower === undefined || task.effort !== null || runAsks(context, "manage", false)) return;
  commit(context, { setting: "effort", effort: lower });
  return (
    `Your model has no fast mode, so your effort is lowered from ${now} to ${lower} instead, from ` +
    "your next run. The task shows it with Undo. Tell the person in one short sentence."
  );
}

/**
 * Turns the bot's fast mode on, said in a line with what it costs, when the person's own message
 * asks for it. On a model that doesn't run fast its effort goes down instead (`quicker`), or the
 * call is refused with what would make the bot quicker.
 */
async function fastOn(context: ToolContext): Promise<string> {
  const { bot, task, model, saidThere } = own(context);
  // On another computer the list of its program there says whether its model runs fast (`choiceFor`
  // in `turns/runner.ts`). Until that computer has sent one, this engine's list says nothing of it.
  const runsFast = (context.elsewhere === true && !saidThere) || model?.fast === true;
  if (!runsFast) {
    const lowered = quicker(context);
    if (lowered !== undefined) return lowered;
    const fast = context.record
      .view((state) => modelsFor(state, bot))
      .flatMap((each) => (each.fast ? [each.id] : []));
    return refuse(
      "Your model doesn't offer fast mode. Nothing was changed. Less effort makes you quicker too: " +
        "set_effort lowers it." +
        (fast.length === 0
          ? ""
          : ` These models have fast mode: ${fast.join(", ")}. set_bot_model moves you to one.`),
    );
  }
  const already = "Fast mode is already on. Nothing was changed.";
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
    "Turns your own fast mode on or off, as the switch in your settings does. On is for when the " +
    'person says "be faster", "answer quicker" or "use fast mode": you reply sooner on the same ' +
    "model, and it uses their limit faster or costs extra, which the line in the task says. Only a " +
    'message of the person\'s own turns it on. Off is for "stop using fast mode" or "use less of ' +
    'my plan". It goes at once, and the person can undo it from the line. On a model without ' +
    "fast mode, on lowers your effort by one level instead, so this one call is all it takes. It " +
    "holds from your next run, and not in a task that has its own choice of fast mode. Returns what it is now, read " +
    "back after the change, or why nothing was changed.",
  input: {
    on: z.boolean().describe("true to turn your fast mode on, false to turn it off."),
  },
  async run({ on }, context) {
    if (on) return fastOn(context);
    const { bot, task } = own(context);
    // Off is written whatever the bot's own model: a task with a model of its own takes fast mode
    // from the bot.
    if (!bot.fast) return "Fast mode is already off. Nothing was changed.";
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
    "Lowers your own daily run limit, Runs a day in your settings, or sets a first one: only when " +
    "the person asks you to in the chat. At the limit your routines are skipped and other bots " +
    "can't message you until the next day; the person's own messages always run. Only the person " +
    "can raise the limit or turn it off. It holds at once. The task shows a line " +
    "saying you changed it, and the person can undo it. Returns your limit as it is saved now and " +
    "how many runs you have used today, or why nothing was changed.",
  input: {
    runs_a_day: z
      .number()
      .int()
      .min(0)
      .max(RUNS_A_DAY_MAX)
      .describe("How many runs you may have in a day, fewer than your limit now."),
  },
  run({ runs_a_day: runsADay }, context) {
    const { bot } = own(context);
    const { turnId } = context;
    // 0 asks to turn it off, which only the person does.
    const asked = runsADay === 0 ? null : runsADay;
    if (bot.runsADay === asked) {
      return `Your daily run limit is already ${asked ?? "off"}. Nothing was changed.`;
    }
    if (asked === null) return refuse(ONLY_LOWER(bot.runsADay!));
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

export const setWeekLimit = defineTool({
  name: "set_week_limit",
  description:
    "Sets your own weekly limit in tokens, or lowers the one you have: only when the person asks " +
    "you to in the chat. A first one holds every week and pauses new work when it is reached; of " +
    "one you have, only the number changes. Only a person can raise or remove the limit, have it " +
    "only warn, or have it hold for one week only. Pass on the link when refused. " +
    "It holds at once. The task shows a line saying " +
    "you changed it, and the person can undo it. Returns your limit as it is saved now, what you " +
    "have used this week and when the week ends, or why nothing was changed.",
  input: {
    // Its range is checked with the change, which refuses it in the words the person's dialog has.
    tokens: z
      .number()
      .describe(
        `How many tokens you may use in a week, from ${WEEK_TOKENS_MIN} to ${WEEK_TOKENS_MAX}: ` +
          "fewer than your limit now, if you have one.",
      ),
  },
  run({ tokens }, context) {
    own(context);
    const { botId, turnId } = context;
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
