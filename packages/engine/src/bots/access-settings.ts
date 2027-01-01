// The settings that say what may reach a bot, or what it may do, which it changes for itself from
// its chat (#3873), as entries of `setting-changes.ts`: which bots may message it, whether it reads
// About you, what it does without asking, and what it asks about before each use (#5129, #9112).
// Less goes at once; more always asks on a card.
import { cleanText, ruledOut, type AllowedAction } from "@clawtrate/agents";
import { basename } from "node:path";
import type { SettingEntry } from "../setting-changes.ts";
import { settingKey, settingWritten } from "../setting-written.ts";
import type { StateView } from "../types.ts";
import type { BotClosedTo } from "../wire/frames.ts";
import { allowedOfBot, putOnAllowed } from "./allowed.ts";
import { asksFirstNamed } from "./ask-first.ts";
import { askedDoing, ownOf, setToHold } from "./ask-words.ts";

const PLACE = "the bot's settings";

type Closed = BotClosedTo | null;

/** The bots a list leaves out; none for one closed to all, which names none. */
const leftOut = (closedTo: Closed): readonly string[] =>
  closedTo === "all" || closedTo === null ? [] : closedTo;

/** The bots of `list` that `than` doesn't leave out. */
const onlyIn = (list: Closed, than: Closed): string[] =>
  leftOut(list).filter((id) => !leftOut(than).includes(id));

/** The most names a sentence gives in full. */
export const NAMES_SHOWN = 3;

const nameOf = (state: StateView, id: string): string => state.bot(id)?.name ?? "a deleted bot";

/** "Ana", "Ana and Kit", "Ana, Kit and 3 more". */
function names(state: StateView, ids: readonly string[]): string {
  const called = ids.map((id) => nameOf(state, id));
  const shown = called.length > NAMES_SHOWN ? called.slice(0, 2) : called;
  const more = called.length - shown.length;
  const last = more > 0 ? `${more} more` : shown.pop()!;
  return shown.length === 0 ? last : `${shown.join(", ")} and ${last}`;
}

/** Whether a bot closed to `from` lets some bot in once it is closed to `to`. */
const opens = (from: Closed, to: Closed): boolean =>
  to !== "all" && (from === "all" || onlyIn(from, to).length > 0);

/** The bots the bot `botId`, closed to `from`, lets in once it is closed to `to`. */
const letIn = (state: StateView, botId: string, from: Closed, to: Closed): string[] =>
  from === "all"
    ? state
        .bots()
        .filter(({ id, status }) => id !== botId && status !== "removed")
        .map(({ id }) => id)
        .filter((id) => !leftOut(to).includes(id))
    : onlyIn(from, to);

/** Whom it no longer takes messages from: by name, or "other bots". */
const whomNot = (state: StateView, from: Closed, to: Closed): string =>
  to === "all" ? "other bots" : names(state, onlyIn(to, from));

/**
 * Whom it takes messages from again: "Ana again", or, for one that took none and lets several in,
 * "other bots again, except Ana and Kit".
 */
function whomAgain(state: StateView, botId: string, from: Closed, to: Closed): string {
  const [added, still] = [letIn(state, botId, from, to), leftOut(to)];
  if (from !== "all" || added.length === 1) return `${names(state, added)} again`;
  return `other bots again${still.length === 0 ? "" : `, except ${names(state, still)}`}`;
}

/** Every bot by name, who is let in first, where the card's own sentence cuts names. */
function everyName(state: StateView, botId: string, from: Closed, to: Closed): string | undefined {
  const [added, still] = [letIn(state, botId, from, to), leftOut(to)];
  const cut = from !== "all" ? added : added.length > 1 ? still : [];
  if (cut.length <= NAMES_SHOWN) return undefined;
  const all = (ids: readonly string[]) => ids.map((id) => nameOf(state, id)).join(", ");
  return `Let in: ${all(added)}${still.length === 0 ? "" : `\nStill left out: ${all(still)}`}`;
}

/** What `bot` takes, once it is closed to `to` and not to `from`. */
const takes = (
  state: StateView,
  bot: { readonly id: string; readonly name: string },
  from: Closed,
  to: Closed,
): string =>
  opens(from, to)
    ? `${bot.name} takes messages from ${whomAgain(state, bot.id, from, to)}.`
    : `${bot.name} no longer takes messages from ${whomNot(state, from, to)}.`;

/** The tools a person knows by what they do, as "asks again before" and "may" say them. */
const TOOL_USES: Readonly<Record<string, readonly [string, string]>> = {
  Read: ["reading any file", "read any file"],
  WebSearch: ["searching the web", "search the web"],
  WebFetch: ["opening web pages", "open web pages"],
  Agent: ["starting helpers", "start helpers"],
  Task: ["starting helpers", "start helpers"],
};
/** Characters of an action a sentence names; its card opens to the whole, as Rules shows it. */
const COMMAND_CHARS = 60;

interface Doing {
  /** After "asks again before". */
  readonly before: string;
  /** After "may". */
  readonly may: string;
  /** What is back on the list, as a sentence starts with it. */
  readonly back: string;
  /** The whole of a command or a path the others show part of. */
  readonly whole?: string;
}

/** The action, as each sentence about it says it. */
function doing(action: AllowedAction): Doing {
  if (action.kind === "file_change") {
    const file = cleanText(basename(action.path), COMMAND_CHARS);
    return {
      ...{ before: `changing ${file}`, may: `change ${file}`, back: `Changing ${file}` },
      ...(file !== action.path && { whole: action.path }),
    };
  }
  if (action.kind === "tool") {
    const known = Object.hasOwn(TOOL_USES, action.tool) ? TOOL_USES[action.tool] : undefined;
    const name = cleanText(action.tool, COMMAND_CHARS);
    const tool = name === action.tool ? name : `${name}…`;
    const [before, may] = known ?? [`using ${tool}`, `use ${tool}`];
    return {
      ...{ before, may, back: `${before.charAt(0).toUpperCase()}${before.slice(1)}` },
      ...(known === undefined && tool !== action.tool && { whole: action.tool }),
    };
  }
  if (action.kind === "read_folder" || action.kind === "read_file") {
    const what =
      action.kind === "read_folder" ? "files in this folder and its subfolders" : "this file";
    return {
      before: "reading " + what,
      may: "read " + what,
      back: "Reading " + what,
      whole: action.path,
    };
  }
  const command = action.command.trim();
  const line = cleanText(command.split("\n")[0]!, COMMAND_CHARS);
  const shown = line === command ? line : `${line}…`;
  return {
    ...{ before: `running ${shown}`, may: `run ${shown}`, back: shown },
    ...(shown !== action.command && { whole: action.command }),
  };
}

const isNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((each) => typeof each === "string");

/** Whether `to` is `from` with something taken off and nothing else changed. */
const takesOff = (from: unknown, to: unknown): boolean =>
  isNames(from) &&
  isNames(to) &&
  to.length < from.length &&
  to.every((each) => from.includes(each));

export const ACCESS_SETTINGS: Readonly<Record<string, SettingEntry>> = {
  /** The bots it takes no message from: `of` is the bot, the value its `closedTo`. */
  "messages-from": {
    command: "bot.update",
    place: PLACE,
    read: (state, of) => state.bot(of)?.closedTo,
    write: (of, value) => ({ botId: of, closedTo: value }),
    access: (from, to) => (opens(from as Closed, to as Closed) ? "more" : "less"),
    words(state, of, from, to) {
      const bot = state.bot(of);
      if (bot === undefined) return undefined;
      const [was, now] = [from as Closed, to as Closed];
      const more = opens(was, now);
      const whole = more ? everyName(state, of, was, now) : undefined;
      return {
        said: () => takes(state, bot, was, now),
        undone: takes(state, bot, now, was),
        card: more
          ? `Let ${bot.name} take messages from ${whomAgain(state, of, was, now)}?`
          : `Make ${bot.name} stop taking messages from ${whomNot(state, was, now)}?`,
        ...(whole !== undefined && { whole }),
        ...(more && { standsFor: letIn(state, of, was, now) }),
      };
    },
  },
  /** Whether it reads About you: `of` is the bot, the value its `usesProfile`. */
  "reads-about-you": {
    command: "bot.update",
    place: PLACE,
    read: (state, of) => state.bot(of)?.usesProfile,
    write: (of, value) => ({ botId: of, usesProfile: value }),
    access: (_from, to) => (to === false ? "less" : "more"),
    words(state, of, _from, to) {
      const bot = state.bot(of);
      if (bot === undefined) return undefined;
      const reads = `${bot.name} reads About you again.`;
      const not = `${bot.name} no longer reads About you.`;
      return to === false
        ? { said: () => not, undone: reads, card: `Make ${bot.name} stop reading About you?` }
        : { said: () => reads, undone: not, card: `Let ${bot.name} read About you?` };
    },
  },
  /**
   * One action it does without asking: `of` is the bot and that action (`allowedOfBot`), the value
   * the action while it is on the bot's list, null once it isn't. A bot only takes one off.
   */
  "asks-again": {
    command: "bot.update",
    place: PLACE,
    read(state, of) {
      const bot = state.bot(of.slice(0, of.lastIndexOf(":")));
      if (bot === undefined) return undefined;
      return bot.allowed.find((action) => allowedOfBot(bot.id, action) === of) ?? null;
    },
    write: (of, _value, from) => ({
      botId: of.slice(0, of.lastIndexOf(":")),
      edit: { allowed: { remove: [from] } },
    }),
    // `bot.update` only takes one off. Undo puts it back as the person's "Always allow" did.
    putBack(state, of, was, commandId) {
      const bot = state.bot(of.slice(0, of.lastIndexOf(":")));
      if (bot === undefined) return { refused: "That bot does not exist." };
      const put = putOnAllowed(state, bot, was as AllowedAction, commandId);
      // Once the bot exists the only limit on putting the action back is the list's capacity.
      return "refused" in put
        ? { refused: "The Always allow list is full.", refusedKind: "undo-rules-full" }
        : { ...put, effects: [] };
    },
    access: () => "less",
    words(state, of, from, to) {
      const bot = state.bot(of.slice(0, of.lastIndexOf(":")));
      if (bot === undefined || from === null || to !== null) return undefined;
      const action = from as AllowedAction;
      const { before, may, back, whole } = doing(action);
      // With Ask before changes off it asks for nothing until that is on.
      const once = bot.permissions === "full" ? " once Ask before changes is on" : "";
      return {
        said: () => `${bot.name} asks again before ${before}${once}.`,
        // A rule wins over the list, one added since too.
        undone: ruledOut(bot.rules, action)
          ? `${back} is back on what ${bot.name} may do without asking. A rule still stops it.`
          : `${bot.name} may ${may} without asking, as before.`,
        card: `Make ${bot.name} ask again before ${before}${once}?`,
        ...(whole !== undefined && { whole }),
      };
    },
  },
  /**
   * One thing it asks the person about before each use: `of` is the bot and that entry
   * (`asksFirstOf`), the value those of its tools that are on the bot's Ask first list.
   */
  "asks-first": {
    command: "bot.update",
    place: PLACE,
    personsOnly: true,
    read(state, of) {
      const { botId, patterns } = asksFirstNamed(of);
      const bot = state.bot(botId);
      return bot && patterns.filter((each) => bot.askFirst.includes(each));
    },
    access: (from, to) => (takesOff(from, to) ? "more" : "less"),
    // It adds, or takes off this one entry, which asks on a card: never any other entry.
    write: (of, value, from) => ({
      botId: asksFirstNamed(of).botId,
      edit: {
        askFirst: takesOff(from, value)
          ? { remove: (from as string[]).filter((each) => !(value as string[]).includes(each)) }
          : { add: value },
      },
    }),
    // The person's Undo takes off what the line put on, and nothing else. What a line took off goes
    // back on with the person's own command.
    putBack(state, of, was, commandId) {
      const { botId, patterns } = asksFirstNamed(of);
      const bot = state.bot(botId);
      if (bot === undefined || !isNames(was)) return { refused: "That bot does not exist." };
      if (was.some((each) => !bot.askFirst.includes(each))) return undefined;
      const added = patterns.filter((each) => !was.includes(each));
      const askFirst = bot.askFirst.filter((each) => !added.includes(each));
      return {
        events: [
          { kind: "bot.asks-first", payload: { botId, askFirst } },
          ...settingWritten(state, settingKey("asks-first", of), commandId),
        ],
        effects: [],
      };
    },
    words(state, of, from, to) {
      const { botId, patterns } = asksFirstNamed(of);
      const bot = state.bot(botId);
      if (bot === undefined || !isNames(from) || !isNames(to)) return undefined;
      const doing = cleanText(askedDoing(patterns[0]!), COMMAND_CHARS);
      if (takesOff(from, to)) {
        const asks = `${bot.name} no longer asks each time before ${doing}.`;
        return {
          said: () =>
            (ownOf(patterns[0]!) ? asks : `From its next run, ${asks}`) +
            (bot.permissions === "ask"
              ? "\nAsk before changes is still on, so it may still ask."
              : ""),
          undone: `${bot.name} asks each time before ${doing} again.`,
          card: `Let ${bot.name} stop asking each time before ${doing}?`,
        };
      }
      // More of this one entry, and never any of another.
      const adds =
        to.length > from.length &&
        from.every((each) => to.includes(each)) &&
        to.every((each) => patterns.includes(each));
      if (!adds) return undefined;
      // Under the line, in small: the rule it still needs to hold. The bot runs as it says this, and
      // no bot runs with programs on its list and its program not asking before them.
      const asksPrograms = [...bot.askFirst, ...to].includes("shell");
      const holds = setToHold(patterns[0]!, bot.rules, asksPrograms, bot.name);
      return {
        // The engine asks about its own tools at each call; its program is told as a run starts.
        said: () =>
          ownOf(patterns[0]!)
            ? `${bot.name} now asks each time before ${doing}.`
            : `From its next run, ${bot.name} asks each time before ${doing}.` +
              (holds === null ? "" : `\n${holds}`),
        undone:
          from.length > 0
            ? `${bot.name}'s Ask first list is as it was before.`
            : `${doing.charAt(0).toUpperCase()}${doing.slice(1)} was taken off ${bot.name}'s Ask first list.`,
        // Never shown: it is refused where another change would ask.
        card: "",
      };
    },
  },
};
