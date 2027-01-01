// The tools a bot changes its own access with (#3873; `bots/access-settings.ts`), each only its own:
// which other bots may message it, whether it reads About you, what it does without asking, and what
// it asks about before each use (#5129, #9112).
// Less goes at once, with a line the person can undo. More always asks the person on a card.
import { settingRefusal } from "../setting-refusal.ts";
import {
  allowedText,
  ASK_FIRST_TOOLS,
  asksHeld,
  checkAskFirst,
  leftToAsk,
  ruleKind,
  serverForm,
  serverOf,
} from "@clawtrate/agents";
import { z } from "zod";
import { allowedOfBot } from "../bots/allowed.ts";
import { asksFirstNamed, asksFirstOf } from "../bots/ask-first.ts";
import { askedDoing, cantAskWhy, hooksOffLine, OWN, OWN_TOOLS } from "../bots/ask-words.ts";
import { isClosedTo } from "../bots/bot.ts";
import { sameName, type BotRow } from "../bots/record.ts";
import { AGENT_NAMES, type BotClosedTo, type CanAsk } from "../wire/frames.ts";
import { changeSetting, heldToOwner } from "./change-setting.ts";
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
    heldToOwner(context, "messages-from");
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
    "allow does. Your rules only the person changes, in Rules in your settings. Ask first there, what " +
    "the person is asked about before each use, is another list, which ask_before_each_use adds to. " +
    "Use it when the person asks. Returns what holds now, read back after the change, or why nothing " +
    "was changed, with what is on the list.",
  input: {
    action: z
      .string()
      .describe("The whole command, the file's full path or the tool's name, as the list has it."),
  },
  ownCard: true,
  async run({ action }, context) {
    // A miss answers with the whole list.
    heldToOwner(context, "asks-again");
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

const ASKED_ALREADY = "You ask before that each time already. Nothing was changed.";
const STOPPED_ALREADY = "You don't ask before that each time already. Nothing was changed.";
/** Names a refusal gives of what the bot can be made to ask about. */
const NAMES_GIVEN = 30;

/** One thing the bot could be made to ask about, as one line of its Rules page has it. */
interface Askable {
  readonly patterns: readonly string[];
  /** Whether it can be now; "not-given": the bot hasn't got that tool. */
  readonly now: CanAsk["connected"] | "not-given";
}

/**
 * All a bot's Rules page is about: the engine's own tools, programs, the web, and the connected
 * tools its agent's last report named, each with its whole server. A server is known only by its
 * tools' names, cut at the first two underscores, so one with two in its own can't be named.
 */
function askable({ agent, tools }: BotRow, can: CanAsk): Askable[] {
  const holdsOwn = asksHeld(agent).includes("own");
  const own = OWN_TOOLS.flatMap((each) => {
    const known = each.tools.filter((tool) => ASK_FIRST_TOOLS.includes(tool));
    const given = known.filter((tool) => !can.without?.includes(tool));
    const now = given.length > 0 || (holdsOwn && ("not-given" as const));
    return { patterns: (given.length > 0 ? given : known).map((tool) => `${OWN}${tool}`), now };
  });
  const apart = can.connected === true ? (can.shellAndWeb ?? true) : can.connected;
  // Another agent's report is not this program's.
  const named = (tools?.agent === agent ? tools.tools : []).filter(
    (each) => each.startsWith("mcp__") && !("refused" in checkAskFirst([each])),
  );
  const serversOf = (names: readonly string[]) =>
    new Set(names.map((each) => `mcp__${serverOf(each).server}`));
  const unclear = serversOf(named.filter((each) => serverOf(each).tool?.includes("__")));
  const servers = [...serversOf(named)].filter((server) => !unclear.has(server));
  const single = named.filter(
    (each) => ruleKind(each) === "tool" && !named.some((other) => other.startsWith(`${each}__`)),
  );
  return [
    ...own,
    ...["shell", "web"].map((pattern) => ({ patterns: [pattern], now: apart })),
    ...[...servers, ...single].map((pattern) => ({ patterns: [pattern], now: can.connected })),
  ];
}

/** The name a tool here gives it by: the engine's own tool's, else as the list has it. */
const plain = (pattern: string): string =>
  pattern.startsWith(OWN) ? pattern.slice(OWN.length) : pattern;

const listed = (names: readonly string[]): string =>
  names.slice(0, NAMES_GIVEN).join(", ") +
  (names.length > NAMES_GIVEN ? ` and ${names.length - NAMES_GIVEN} more` : "");

/**
 * Takes what `name` names off the bot's own list, once the person allowed it on a card. Only what is
 * on the list: the rest of what it asks about is Ask before changes.
 */
async function stopAsking(context: ToolContext, bot: BotRow, name: string): Promise<string> {
  const named = [name, `${OWN}${name}`].map((each) => asksFirstOf(bot.id, each));
  const entry = bot.askFirst.find((each) => named.includes(asksFirstOf(bot.id, each)));
  if (entry === undefined) {
    const list = [...new Set(bot.askFirst.map(plain))];
    return refuse(
      "That isn't on what you ask about each time. Nothing was changed." +
        (list.length === 0 ? "" : ` On it: ${listed(list)}.`) +
        (bot.permissions === "ask"
          ? " You ask because Ask before changes is on. Only if the person wants no more asking at " +
            "all, set_asking shows them the card that turns it off."
          : ""),
    );
  }
  const { server, tool } = entry.startsWith("mcp__") ? serverOf(entry) : { server: "" };
  if (!entry.startsWith(OWN) && tool !== undefined && bot.askFirst.includes(`mcp__${server}`))
    return refuse(
      `All of ${server} is on your list too, so you would still ask. Nothing was changed. To stop, ` +
        `take mcp__${server} off, if the person wants that.`,
    );
  return changeSetting(context, "asks-first", asksFirstOf(bot.id, entry), [], STOPPED_ALREADY);
}

/** Refuses a name that is none of `all`, with those it is part of, or else what there is. */
function notNamed(name: string, all: readonly Askable[], deny: readonly string[]): never {
  const [part, can] = [
    serverForm(name.trim()).slice("mcp__".length),
    all.filter(({ patterns, now }) => now === true && leftToAsk(patterns, deny).length > 0),
  ];
  const near = can.flatMap(
    ({ patterns }) =>
      patterns.map(plain).find((each) => part !== "" && serverForm(each).includes(part)) ?? [],
  );
  if (near.length > 0)
    return refuse(
      `That isn't a whole name. Nothing was changed. It could be: ${listed(near)}. Ask the person ` +
        "which they mean when their words don't say.",
    );
  const names = can
    .map(({ patterns }) => patterns[0]!)
    .filter((each) => ruleKind(each) !== "tool" || each.startsWith(OWN))
    .map(plain);
  return refuse(
    "You can't be made to ask about that. Nothing was changed." +
      (names.length === 0
        ? ""
        : ` What can be on your list: ${listed(names)}${names.some((each) => each.startsWith("mcp__")) ? ", or one tool of a service" : ""}.`),
  );
}

export const askBeforeEachUse = defineTool({
  name: "ask_before_each_use",
  description:
    "Makes you ask the person before each use of one thing, as Ask first in Rules in your settings " +
    "does, or with on false lets you stop asking about it, as when they say \"you don't have to ask " +
    'before the web any more". That shows them a card, and only their press does it. It changes your ' +
    "own list alone: another bot's list is in that bot's settings. Use it only when the person asks for it in the chat, and ask " +
    "them which they mean when their words fit more than one. Tell them all it returns. " +
    "Clawtrate's own tools ask from the next use, the rest from your next run. The task shows a line " +
    "the person can undo. Returns what holds now, read back after the change, or why nothing was " +
    "changed, with the names there are.",
  input: {
    name: z
      .string()
      .describe(
        "The exact name of one: a Clawtrate tool, such as message_bot (any routine tool stands for " +
          "them all); a whole connected service, as mcp__mail is for mail; one of its tools, such as " +
          "mcp__mail__send; shell for running programs; or web for browsing the web.",
      ),
    on: z
      .boolean()
      .optional()
      .describe(
        "false to stop asking about it, which the person allows on a card. Else leave it out.",
      ),
    bot: z.string().optional().describe("Another bot's name, when the person named one."),
  },
  ownCard: true,
  async run({ name, on, bot: named }, context) {
    // A miss answers with the names there are.
    heldToOwner(context, "asks-first");
    const { bot, bots } = mine(context);
    const other = named === undefined ? bot : botNamed(bots, named);
    if (other?.id !== bot.id)
      return refuse(
        other === undefined
          ? "No bot of the person's has that name. Nothing was changed."
          : settingRefusal(
              `You can only change your own list. Only the person can change ${other.name}'s list.`,
              { part: "rules", botId: other.id },
            ),
      );
    if (plain(name) === "send_gmail")
      return on === false
        ? refuse(
            "Sending from a connected Google account always asks the person. Nothing was changed.",
          )
        : "Sending from a connected Google account always asks the person already. Nothing was changed.";
    if (on === false) return stopAsking(context, bot, name);
    // Where nobody says, the change's own check does.
    const all = askable(bot, context.canAsk?.()(bot) ?? { connected: true });
    const deny = bot.rules?.deny ?? [];
    const found = all.find(({ patterns }) =>
      patterns.some((each) => each === name || each === `${OWN}${name}`),
    );
    if (found === undefined) return notNamed(name, all, deny);
    const { patterns, now } = found;
    const [first] = patterns as [string];
    const left = leftToAsk(patterns, deny);
    if (left.length === 0)
      return refuse(
        settingRefusal(
          "That is turned off for you in Rules, so there is nothing to ask about. Nothing was changed.",
          { part: "rules" },
        ),
      );
    if (leftToAsk(left, bot.askFirst).length === 0) return ASKED_ALREADY;
    if (now === "not-given")
      return refuse(
        "You don't have that tool, so there is nothing to ask about. Nothing was changed.",
      );
    if (now !== true) {
      const program = AGENT_NAMES[bot.agent];
      const words = first.startsWith(OWN)
        ? `${program} can't ask before ${askedDoing(first)}.`
        : cantAskWhy(first, now, program, bot.worksOn !== null, bot.name);
      return refuse(`${words} Nothing was changed.`);
    }
    const of = asksFirstOf(bot.id, first);
    const to = asksFirstNamed(of).patterns.filter(
      (each) => left.includes(each) || bot.askFirst.includes(each),
    );
    const said = await changeSetting(context, "asks-first", of, to, ASKED_ALREADY);
    if (first.startsWith(OWN)) return `${said} It holds from the next use.`;
    return bot.agent === "claude" ? `${said} Tell the person: ${hooksOffLine(bot.name)}` : said;
  },
});

/** The tools a bot changes its own access with. */
export const ACCESS_TOOLS = [setMessagesFrom, setReadsAboutYou, askAgain, askBeforeEachUse];
