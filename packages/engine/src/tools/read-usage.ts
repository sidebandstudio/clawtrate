// The tool a bot tells the person with what their plans have left and what the bots used this week
// (#9110), from what the record already keeps: nothing is asked of a program.
import { clockTime } from "../checkins/commands.ts";
import { ownZone } from "../situation.ts";
import { subscriptionName } from "../subscriptions/record.ts";
import { ownersTurn, wordsMayManage } from "../turns/speaker.ts";
import { holding, tokensText, weekOf } from "../turns/week-limit.ts";
import { isOffered, type LimitWindow, type ShellSubscription } from "../wire/frames.ts";
import { defineTool, refuse } from "./tool.ts";

const NOT_THEIRS = "Only a Manager or the owner can see this.";
/** The bots named; the rest are counted. */
const BOTS_SHOWN = 20;

/** "5-hour limit", "weekly limit", or the name of a model's own. */
function called({ id, name, windowMinutes }: LimitWindow): string {
  if (name !== undefined) return `${name} limit`;
  if (id === "five_hour" || windowMinutes === 300) return "5-hour limit";
  if (id === "seven_day" || windowMinutes === 10_080) return "weekly limit";
  return windowMinutes === undefined ? "limit" : `${Math.round(windowMinutes / 60)}-hour limit`;
}

function left({ limits, out }: Pick<ShellSubscription, "limits" | "out">, zone: string): string {
  // A run can meet the limit after the last percentage was read, so that one is no longer so.
  if (out !== null)
    return out.until === null ? "used up for now" : `used up, resets ${clockTime(out.until, zone)}`;
  if (limits === null) return "its program hasn't said what is left yet";
  if (limits.none) return "its program gives no plan limits for this sign-in";
  const windows = limits.windows.flatMap((window) => {
    if (window.usedPercent === undefined) return [];
    const used = Math.round(window.usedPercent);
    const resets =
      window.resetsAt === undefined
        ? ""
        : `, resets ${clockTime(Date.parse(window.resetsAt), zone)}`;
    return [`${called(window)}: ${used}% used, ${Math.max(0, 100 - used)}% left${resets}`];
  });
  if (windows.length === 0) return "nothing known since its limits last reset";
  return `${windows.join("; ")} (as of ${clockTime(limits.seenAt, zone)})`;
}

export const readUsage = defineTool({
  name: "read_usage",
  description:
    "Reads how much of each of the person's plans is used and left, when each limit resets, and how " +
    'many tokens each bot used this week. Call it for "how much have I used?" or "am I close to my ' +
    'limit?". "How much is left?" with nothing more means their plan too: call it, look nowhere ' +
    "else, and don't add what else they may mean. It isn't for a question about something else, " +
    "such as disk space or a budget in a file. It changes nothing. It has no amounts of money. " +
    "Answer with the numbers that were asked for, in a sentence or two.",
  input: {},
  run(_input, context) {
    const { record, turnId } = context;
    const may = record.view(
      (state) =>
        wordsMayManage(state, turnId) &&
        (turnId === undefined || state.team() || ownersTurn(state, turnId)),
    );
    if (!may) return refuse(NOT_THEIRS);
    const at = (context.now ?? Date.now)();
    const zone = ownZone();
    const plans = record
      .shell(at)
      .subscriptions.filter(({ agent }) => isOffered(agent))
      .filter(({ limits, out, isDefault }) => limits !== null || out !== null || !isDefault)
      .map((each) => `- ${subscriptionName(each)}: ${left(each, zone)}.`);
    const week = weekOf(at);
    const bots = record
      .view((state) =>
        state
          .bots()
          .filter(({ status }) => status !== "removed")
          .map((bot) => ({
            name: bot.name,
            ...state.weekUse(bot.id, week),
            limit: holding(bot, at)?.tokens,
          })),
      )
      .filter(({ tokens, untold }) => tokens > 0 || untold > 0)
      .sort((a, b) => b.tokens - a.tokens);
    const lines = bots.slice(0, BOTS_SHOWN).map(({ name, tokens, untold, partly, limit }) => {
      const runs = `${untold} ${untold === 1 ? "run" : "runs"}`;
      if (tokens === 0) return `- ${name}: not known, as ${runs} didn't say how many tokens.`;
      return (
        `- ${name}: ${untold + partly > 0 ? "at least " : ""}${tokensText(tokens)} tokens` +
        (limit === undefined ? "" : ` of its weekly limit of ${tokensText(limit)}`) +
        (untold === 0 ? "" : ` (${runs} didn't say how many)`)
      );
    });
    const more = bots.slice(BOTS_SHOWN);
    if (more.length > 0) {
      const unsure = more.some(({ untold }) => untold > 0) ? " or didn't say how much" : "";
      lines.push(`- ${more.length} more bots used less${unsure}.`);
    }
    return {
      text: [
        "The person's plans:",
        ...(plans.length === 0 ? ["- No program has said what is left yet."] : plans),
        `Tokens the bots used since ${clockTime(week.from, zone)}, finished runs only:`,
        ...(lines.length === 0 ? ["- None."] : lines),
      ].join("\n"),
      setting: { place: "usage" },
    };
  },
});
