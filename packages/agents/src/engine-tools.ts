// The engine's own tools, as the adapters see them when a bot asks first: which of them run with
// no card, and what a card says for the rest. The engine's tool server is known by the name the
// engine gives it at launch (`TOOL_SERVER_NAME`), never by a tool's name alone.

import type { EngineToolCard, OpenSessionInput } from "./adapter.ts";
import { cleanText } from "./text.ts";

/** The name each program knows the engine's own tool server by. */
export const TOOL_SERVER_NAME = "clawtrate";

/** The engine's own tool server as an adapter knows it: its name, and the engine's card words. */
export interface EngineServer {
  readonly name: string;
  readonly card?: EngineToolCard | undefined;
}

/** The session's engine server: only when the engine gave it a tool server. */
export const engineServer = (input: OpenSessionInput): EngineServer | undefined =>
  input.toolServer === undefined
    ? undefined
    : { name: TOOL_SERVER_NAME, card: input.engineToolCard };

/**
 * The engine's tools that need no card when asking: each reaches only the person or the bot
 * itself. A tool not listed asks, so a tool added later asks until it is put here.
 */
export const OWN_TOOLS: ReadonlySet<string> = new Set([
  // Puts a question to the person; the person's answer is all it does.
  "ask_question",
  // Hands the person a file from the bot's own folder, in the task they are reading.
  "send_file",
  // Changes the bot's own name, with a line in the task the person can undo.
  "rename_bot",
  // Changes the bot's own picture.
  "set_bot_picture",
  // Starts a task of the bot's own, whose turns ask first as this one's do.
  "start_task",
  // Reads a task the engine lets this bot read; it changes nothing.
  "read_task",
]);

/** A card names a bot, a routine's time or a field at most this many characters long. */
export const CARD_NAME_MAX_CHARS = 80;
/** And the first words of a message, a job or a routine's text up to this many. */
export const CARD_WORDS_MAX_CHARS = 120;

const named = (value: unknown): string | undefined => {
  const text = typeof value === "string" ? cleanText(value, CARD_NAME_MAX_CHARS) : "";
  return text === "" ? undefined : text;
};

/** The first words of `value`, one line, cut at a word with "…" when it is longer. */
function firstWords(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const whole = cleanText(value, Infinity);
  if (whole === "") return undefined;
  const cut = cleanText(whole, CARD_WORDS_MAX_CHARS);
  if (cut === whole) return whole;
  // Cut inside a word: back to the space before it, when there is one.
  const space = whole[cut.length] === " " ? cut.length : cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A name as it was typed, in straight quotes, so it is not read as a known bot's name. */
const quoted = (value: unknown): string | undefined => {
  const text = named(value);
  return text === undefined ? undefined : `"${text}"`;
};

const joined = (head: string, rest: string | undefined) =>
  rest === undefined ? head : `${head}: ${rest}`;

/** When a routine runs, in the words its input gives. */
function when(input: Record<string, unknown>): string | undefined {
  const at = named(input.at);
  if (at !== undefined) return `at ${at}`;
  const every = input.every_minutes;
  if (typeof every === "number" && Number.isFinite(every)) {
    return every === 1 ? "every minute" : `every ${every} minutes`;
  }
  const cron = named(input.cron);
  if (cron === undefined) return undefined;
  const zone = named(input.time_zone);
  return zone === undefined ? `on ${cron}` : `on ${cron} (${zone})`;
}

/** "send_file" as a person would read it: "Send file". */
const readable = (tool: string) => {
  const words = cleanText(tool.replace(/[_-]+/gu, " "), CARD_NAME_MAX_CHARS);
  return words === "" ? "Use a tool" : `${words[0]!.toUpperCase()}${words.slice(1)}`;
};

/**
 * What a card says the bot wants to do with one of the engine's tools, built from the call's own
 * input, cleaned and bounded: never the tool's bare title. `known.botName`: the current name of
 * the bot a message goes to, as the engine resolves it; without it the bot is named as typed.
 */
export function engineToolPrompt(
  tool: string,
  input: Record<string, unknown>,
  known: { readonly botName?: string } = {},
): string {
  switch (tool) {
    case "message_bot": {
      const to = named(known.botName) ?? quoted(input.bot) ?? "a bot";
      return joined(`Message ${to}`, firstWords(input.message));
    }
    case "make_bot": {
      // The new bot takes its maker's agent, model and permissions, and a card is made only when
      // the maker asks first: so does the new bot.
      const name = named(input.name);
      const what = joined(
        name === undefined ? "Make a bot" : `Make a bot named ${name}`,
        firstWords(input.job),
      );
      return `${what.replace(/[.,;:!?]+$/u, "")}, also asking first`;
    }
    case "schedule_check_in": {
      const name = quoted(input.name);
      const head = name === undefined ? "Schedule a routine" : `Schedule a routine ${name}`;
      const each = input.new_task_each_time === true ? "a new task each time" : undefined;
      return [joined(head, firstWords(input.text)), when(input), each]
        .filter((part) => part !== undefined)
        .join(", ");
    }
    default: {
      const text = firstWords(Object.values(input).find((value) => firstWords(value)));
      return text === undefined
        ? `${readable(tool)}, with nothing given`
        : `${readable(tool)}: ${text}`;
    }
  }
}

/** A card's words for a call of the engine's tool: the engine's own when it gives any. */
export const engineCard = (
  server: EngineServer,
  tool: string,
  input: Record<string, unknown>,
): string => server.card?.(tool, input) ?? engineToolPrompt(tool, input);
