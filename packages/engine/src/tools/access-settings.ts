// The tools a bot changes its own access with (#3873; `bots/access-settings.ts`), each only its own:
// which other bots may message it, whether it reads About you, and what it does without asking.
// Less goes at once, with a line the person can undo. More always asks the person on a card.
import { allowedText } from "@clawtrate/agents";
import { z } from "zod";
import { allowedOfBot } from "../bots/allowed.ts";
import { isClosedTo } from "../bots/bot.ts";
import { sameName } from "../bots/record.ts";
import type { BotClosedTo } from "../wire/frames.ts";
import { changeSetting } from "./change-setting.ts";
import { botNamed } from "./message-bot.ts";
import { defineTool, refuse, type ToolContext } from "./tool.ts";

const SO_ALREADY = "It is like that already. Nothing was changed.";
const NOT_READY = "Your settings can't be changed now. Nothing was changed.";

/** The bots that aren't removed, and which of them calls. */
function mine(context: ToolContext) {
  const bots = context.record.view((state) =>
    state.bots().filter(({ status }) => status !== "removed"),
  );
  const bot = bots.find(({ id }) => id === context.botId);
  return bot === undefined ? refuse(NOT_READY) : { bot, bots };
}

export const setMessagesFrom = defineTool({
  name: "set_messages_from",
  description:
    "Changes which of the person's other bots may message you, as Messages from other bots in your " +
    "settings does. With on set to false you take no new messages from that bot, or from any bot " +
    "when you name none: it holds at once, and the task shows a line the person can undo. A task " +
    "another bot started before goes on. With on set to true it asks the person on a card and " +
    "waits: only their press lets a bot message you again. Use it when the person asks. Returns " +
    "what holds now, read back after the change, or why nothing was changed.",
  input: {
    on: z.boolean().describe("false to take no messages; true to ask to take them again."),
    bot: z.string().optional().describe("The other bot's name. Leave it out for every other bot."),
  },
  ownCard: true,
  async run({ on, bot: named }, context) {
    const { bot, bots } = mine(context);
    const others = bots.filter(({ id }) => id !== bot.id);
    let to: BotClosedTo | null = on ? null : "all";
    if (named !== undefined) {
      const other = botNamed(others, named);
      if (other === undefined) {
        const [first, second] = others.filter(({ name }) => sameName(name, named));
        return refuse(
          second === undefined
            ? "No other bot has that name. Nothing was changed."
            : `More than one of your bots is called ${first!.name}. Nothing was changed.`,
        );
      }
      if (isClosedTo(bot.closedTo, other.id) !== on) return SO_ALREADY;
      // Let in alone by a bot that takes none, it leaves every other out by name, as Settings does.
      const out = bot.closedTo === "all" ? others.map(({ id }) => id) : (bot.closedTo ?? []);
      const left = on ? out.filter((id) => id !== other.id) : [...out, other.id];
      to = left.length === 0 ? null : left;
    }
    return changeSetting(context, "messages-from", bot.id, to, SO_ALREADY);
  },
});

export const setReadsAboutYou = defineTool({
  name: "set_reads_about_you",
  description:
    "Changes whether you read About you, what the person's bots remember about them, as Uses your " +
    "profile in your settings does. With on set to false you stop, and can't save to it: the task " +
    "shows a line the person can undo. With on set to true it asks the person on a card and waits: " +
    "only their press gives it back. It holds from your next run. Use it when the person asks. " +
    "Returns what holds now, read back after the change, or why nothing was changed.",
  input: { on: z.boolean().describe("false to stop reading it; true to ask to read it again.") },
  ownCard: true,
  run: ({ on }, context) =>
    changeSetting(context, "reads-about-you", context.botId, on, SO_ALREADY),
});

export const askAgain = defineTool({
  name: "ask_again",
  description:
    "Takes one thing off what you do without asking, which the person once answered Always allow " +
    "for, as Remove in Rules in your settings does: then you ask before it again. It holds at once, " +
    "and the task shows a line the person can undo. It never adds one: only the person's own Always " +
    "allow does. The tools the person is asked about before each use are another list, which only the " +
    "person changes. Use it when the person asks. Returns what holds now, read back after the " +
    "change, or why nothing was changed, with what is on the list.",
  input: {
    action: z
      .string()
      .describe("The whole command, the file's full path or the tool's name, as the list has it."),
  },
  ownCard: true,
  async run({ action }, context) {
    const { bot } = mine(context);
    // This tool is only given here, so it speaks of what was allowed here.
    const allowed = bot.allowed.filter(({ on }) => on === undefined);
    // A command may start or end with a space or a line break, which a bot seldom gives.
    const found =
      allowed.find((each) => allowedText(each) === action) ??
      allowed.find((each) => allowedText(each).trim() === action.trim());
    if (found === undefined) {
      const list = allowed.map((each) => JSON.stringify(allowedText(each))).join(", ");
      return refuse(
        list === ""
          ? "There is nothing you do without asking by an Always allow. Nothing was changed."
          : `That isn't on what you do without asking. Nothing was changed. On it: ${list}.`,
      );
    }
    return changeSetting(context, "asks-again", allowedOfBot(bot.id, found), null, SO_ALREADY);
  },
});

/** The tools a bot changes its own access with. */
export const ACCESS_TOOLS = [setMessagesFrom, setReadsAboutYou, askAgain];
