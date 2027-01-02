// The engine's own tools, as the adapters see them when a bot asks first: which of them run with
// no card, and what a card says for the rest. The engine's tool server is known by the name the
// engine gives it at launch (`TOOL_SERVER_NAME`), never by a tool's name alone.

import type { EngineAsks, EngineToolCard, OpenSessionInput, RequestEvent } from "./adapter.ts";
import { TOOL_SERVER_NAME } from "./rules.ts";
import { cronWords, everyWords, onceWords, zoneCity } from "./schedule-words.ts";
import { cleanText } from "./text.ts";

export { TOOL_SERVER_NAME };
/**
 * How long a program is told to wait for an answer from the engine's tool server, where it takes a
 * limit for one server: a day. A person's answer can take that long, and a program's own limit is
 * minutes.
 */
export const TOOL_CALL_LIMIT_MS = 24 * 60 * 60_000;

/**
 * How a call of the engine's tool that started a task names it: a `resource_link` in its result
 * whose address is this followed by the task's id, put there by the engine when it made the task.
 */
export const STARTED_TASK_ADDRESS = "clawtrate:task/";
/** A started task's id is at most this long. */
export const STARTED_TASK_ID_MAX_CHARS = 128;

/**
 * Where a call of the engine's tool carries its ticket (`ToolServer.ticket`): the key in the
 * request's `_meta`, or, from a program that can only change a call's arguments, the argument the
 * engine takes out before the tool reads them. The engine's handler takes a ticket once, as proof
 * that this call is the work item the ticket was made for.
 */
export const ENGINE_TICKET = "clawtrate/ticket";
export const ENGINE_TICKET_ARGUMENT = "clawtrate_ticket";
/**
 * Where the engine's answer to a call carries its receipt, in the result's `_meta`, for an adapter
 * that can only tell a call as the engine answered it, once done (`WorkItemEvent.engineReceipt`).
 */
export const ENGINE_RECEIPT = "clawtrate/receipt";
/** A ticket or a receipt: the engine's own random words, never longer than this. */
export const ENGINE_PROOF_MAX_CHARS = 64;

/** A ticket or receipt as a request or a result carries it in its `_meta`; undefined for none. */
export function proofIn(meta: unknown, key: string): string | undefined {
  if (typeof meta !== "object" || meta === null) return undefined;
  const value = (meta as Record<string, unknown>)[key];
  return typeof value === "string" && value !== "" && value.length <= ENGINE_PROOF_MAX_CHARS
    ? value
    : undefined;
}

/**
 * The task a call's result says it started: the one `resource_link` among `links` whose address
 * is `STARTED_TASK_ADDRESS` and an id; undefined for none or several. Read only from a call of the
 * engine's own tool server: another server can say anything.
 */
export function startedTaskOf(links: unknown): string | undefined {
  if (!Array.isArray(links)) return undefined;
  const ids = links.flatMap((link: unknown) => {
    if (typeof link !== "object" || link === null) return [];
    const { type, uri } = link as Record<string, unknown>;
    if (type !== undefined && type !== "resource_link") return [];
    if (typeof uri !== "string" || !uri.startsWith(STARTED_TASK_ADDRESS)) return [];
    const id = uri.slice(STARTED_TASK_ADDRESS.length);
    return id !== "" && id.length <= STARTED_TASK_ID_MAX_CHARS ? [id] : [];
  });
  return ids.length === 1 ? ids[0] : undefined;
}

/**
 * The engine's own tool server as an adapter knows it: its name, the engine's card words, and
 * the calls it asks about itself (`OpenSessionInput.engineAsks`).
 */
export interface EngineServer {
  readonly name: string;
  readonly card?: EngineToolCard | undefined;
  readonly asks?: EngineAsks | undefined;
}

/**
 * The engine's server for a call made now: none while the server under its name isn't known to be
 * the engine's own, so a call to it is asked about, and named on its card, as any other server's.
 */
export const ownServer = (server: EngineServer | undefined): EngineServer | undefined =>
  server?.asks?.own() === false ? undefined : server;

/** The session's engine server: only when the engine gave it a tool server. */
export const engineServer = (input: OpenSessionInput): EngineServer | undefined =>
  input.toolServer === undefined
    ? undefined
    : { name: TOOL_SERVER_NAME, card: input.engineToolCard, asks: input.engineAsks };

/**
 * The engine's tools that need no card when asking: each reaches only the person or the bot
 * itself. A tool not listed asks, so a tool added later asks until it is put here.
 */
export const OWN_TOOLS: ReadonlySet<string> = new Set([
  // Puts a question to the person; the person's answer is all it does.
  "ask_question",
  // Hands the person a file from the bot's own folder, in the task they are reading.
  "send_file",
  // Runs in the page sandbox or delivers a page to the bot’s own conversation.
  "preview_page",
  "render_page",
  // Changes the bot's own name, with a line in the task the person can undo.
  "rename_bot",
  // Changes the bot's own picture.
  "set_bot_picture",
  // Starts a task of the bot's own, whose turns ask first as this one's do: only the first in a
  // turn (`FREE_TASKS_A_TURN`), so one message cannot fan out unasked.
  "start_task",
  // Sends to a task of the bot's own that it started, whose turns ask first as this one's do:
  // counted with `start_task`, so only the turn's first of the two runs with no card.
  "message_task",
  // Reads a task the engine lets this bot read; it changes nothing.
  "read_task",
  // Lists the bot's own tasks; it changes nothing.
  "list_tasks",
  // Read the apps the bot may use; they change nothing but the words of its chat.
  "list_apps",
  "read_app",
  "read_app_records",
  // Changes entries of an app the bot made or a person lets it change, each change there to undo.
  "change_app_records",
  // Makes an app in the bot's own chat, or proposes a version of one, which a person's own takes only
  // when they say so.
  "make_app",
  "revise_app",
  // Reads and updates only widgets kept by this bot.
  "widget_guide",
  "make_widget",
  "update_widget",
  // Hands the running turn what the person's brief may be written from; it changes nothing else.
  "start_brief",
  // Writes the person's brief as the bot's own reply in its own task.
  "publish_brief",
  // Shows the person a card proposing a brief on a schedule; it schedules nothing.
  "propose_brief",
  // Lists the person's bots and bot teams; it changes nothing.
  "list_bot_teams",
  // Shows the person the card whose button opens the bot's Google access; only they connect and choose.
  "connect_google",
  // Shows the person a card proposing a bot team; only their own save makes or changes one.
  "propose_bot_team",
  // Save to, remove from and correct in place the bot's own memory, its task's notes or the
  // person's profile.
  "remember",
  "forget",
  "replace_memory",
  // Looks at why a bot may not answer, as Get help does; it changes nothing.
  "check_bot",
  // Read the subscriptions and their models as Settings shows them, or read the models again.
  "list_subscriptions",
  "refresh_models",
  // Reads the person's other computers as their Mac app lists them; it changes nothing.
  "list_computers",
  // Reads the settings of the app the person writes from, or changes one, with a line in the task
  // they can undo.
  "read_app_settings",
  "change_app_setting",
  // Looks for an update of the app the person writes from, or has it download one, with a line in
  // the task; the restart is only ever theirs.
  "check_app_update",
  // Shows the person the way to the page for a speech service's key, and what came of it, never the
  // key: only they add one.
  "open_voice_settings",
  // Lists the devices paired with the bot's computer as Settings does; it changes nothing.
  "list_devices",
  // Shows the person the button that opens Invite; it invites nobody.
  "invite_someone",
  // Reads what the plans have left and what the bots used; it changes nothing.
  "read_usage",
  // Asks the update feed whether a newer Clawtrate is out; it changes nothing.
  "check_for_update",
  // Says whether macOS lets the bots read one of three folders, and nothing of what is in it.
  "check_folder",
  // Says whether Clawtrate connects an app, and changes nothing.
  "connect_app",
  // List a T3 Code project's threads and read one, on the bot's computer; they change nothing.
  "list_t3_threads",
  "read_t3_thread",
  // Turns T3 Code off for the bots, with a line the person can undo. To turn it on it puts a card of
  // its own to the owner, and only their press does.
  "set_t3_code",
  // Change the bot's own job and instructions, with a line in the task the person can undo.
  "set_job",
  "set_instructions",
  // Turns the bot's own asking on; it never turns it off.
  "set_asking",
  // Moves a skill of the bot's own to its archive or back, with a line the person can undo; the engine
  // puts up its own card for it where the bot asks first.
  "remove_skill",
  // Makes the bot ask before it uses its Mac, or takes its control there down to looking, each with a
  // line the person can undo. The other way it puts a card of its own to the person, and only their
  // press gives it.
  "set_mac_access",
  "set_mac_level",
  // Has the person's Mac app add a computer it finds. The engine puts up its own card for it, with the
  // computer's address, which the call doesn't have, wherever one is needed.
  "add_computer",
  // Has it remove one, always after the engine's own card.
  "remove_computer",
  // Lists the bot's own routines; it changes nothing.
  "list_routines",
  // Stop one of the bot's own routines, with a line in the task the person can undo. Turning one
  // back on, and changing when it runs or what it is sent, ask as making one does.
  "pause_routine",
  "remove_routine",
  // Makes the bot quicker, or turns its own fast mode on or off, with a line in the task the person
  // can undo. Only the person's own message does, and what costs them money asks on a card of its own.
  "set_fast_mode",
  // Lowers the bot's own daily run limit when the person asks it to, with a line in the task the
  // person can undo. Raising it or taking it off asks on a card of the engine's own.
  "set_run_limit",
  // The same for its weekly limit in tokens.
  "set_week_limit",
]);

/** A turn's first task of the bot's own runs with no card; any more in that same turn ask. */
export const FREE_TASKS_A_TURN = 1;

/** The tools that start or send to a task of the bot's own, counted together in a turn. */
export const OWN_TASK_TOOLS: ReadonlySet<string> = new Set(["start_task", "message_task"]);

/**
 * Whether a call of the engine's `tool` runs with no card when asking. `count`, for a tool of
 * `OWN_TASK_TOOLS`: how many of their calls the running turn has made, let through or asked, this
 * one included.
 */
export const runsWithNoCard = (tool: string, count = 0): boolean =>
  // The engine asks in the task before the first computer action, even for a bot that never asks.
  tool === "computer" ||
  (OWN_TOOLS.has(tool) && (!OWN_TASK_TOOLS.has(tool) || count <= FREE_TASKS_A_TURN));

/** A card names a bot, a routine's time or a field at most this many characters long. */
export const CARD_NAME_MAX_CHARS = 80;
/** An effort level in full: as long as a model's list may name one. */
export const CARD_LEVEL_MAX_CHARS = 100;
/**
 * When a routine runs in full: a cron expression that lists every minute, hour, day and month one
 * by one is shorter.
 */
export const CARD_TIME_MAX_CHARS = 400;
/** And the first words of a message, a job or a routine's text up to this many. */
export const CARD_WORDS_MAX_CHARS = 120;

/** `value` as one line, ending in "…" when it is longer than a card shows. */
const named = (value: unknown, most = CARD_NAME_MAX_CHARS): string | undefined => {
  const whole = typeof value === "string" ? cleanText(value, Infinity) : "";
  if (whole === "") return undefined;
  return whole.length <= most ? whole : `${cleanText(whole, most - 1)}…`;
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

/**
 * What would end a name in quotes early: any double quotation mark, or what looks like one, and two
 * apostrophes together.
 */
const DOUBLE =
  '"\\u00AB\\u00BB\\u02BA\\u05F4\\u201C-\\u201F\\u2033\\u2036\\u275D\\u275E\\u3003\\u300C-\\u300F\\u301D-\\u301F\\uFF02';
const SINGLE = "'\\u02BC\\u2018\\u2019\\u2032";
const QUOTATION = new RegExp(`[${SINGLE}]*[${DOUBLE}][${DOUBLE}${SINGLE}]*|[${SINGLE}]{2,}`, "gu");

/** `named`, to go in quotes: a quotation mark in it, or a run of them, is written as `'`. */
const inQuotes = (value: unknown) => named(value)?.replace(QUOTATION, "'");

/** A name as it was typed, in straight quotes, so it is not read as a known bot's name. */
const quoted = (value: unknown): string | undefined => {
  const text = inQuotes(value);
  return text === undefined ? undefined : `"${text}"`;
};

const joined = (head: string, rest: string | undefined) =>
  rest === undefined ? head : `${head}: ${rest}`;

/** A single time that says its own offset from UTC, or `Z`. */
const WITH_OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/iu;

/**
 * When a routine runs, in the words the Routines page has for it, and the city of the time zone its
 * time is in. `here`: the engine's own zone, where the card's maker knows it, which a schedule with
 * no zone runs in; without it a single time is told in UTC. A cron expression those words have none
 * for is said as written.
 */
function when(input: Record<string, unknown>, here: string | undefined): string | undefined {
  const at = named(input.at);
  if (at !== undefined) {
    const ms = WITH_OFFSET.test(at) ? Date.parse(at) : Number.NaN;
    const zone = here ?? "UTC";
    return Number.isNaN(ms) ? `at ${at}` : `${onceWords(ms, zone)} ${zoneCity(zone)}`;
  }
  const every = input.every_minutes;
  if (typeof every === "number" && Number.isFinite(every)) return everyWords(every * 60_000);
  const cron = named(input.cron, CARD_TIME_MAX_CHARS);
  if (cron === undefined) return undefined;
  const on = cronWords(String(input.cron)) ?? `on ${cron}`;
  const zone = named(input.time_zone) ?? here;
  return zone === undefined ? on : `${on} ${zoneCity(zone)}`;
}

/** The days of the week, in the order a cron expression numbers them from 0. */
export const ROUTINE_DAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

/** When a routine would run, from `change_routine_schedule`'s input; undefined for one it refuses. */
function newTimes(input: Record<string, unknown>): string | undefined {
  const { days } = input;
  const zone = named(input.time_zone);
  const at = /^(\d{2}):(\d{2})$/u.exec(String(input.time));
  if (!Array.isArray(days) || days.length === 0 || at === null || zone === undefined)
    return undefined;
  const numbers = days.map((day) => ROUTINE_DAYS.indexOf(day));
  // A day it doesn't know, or a time not on the clock, is no cron expression.
  const words = cronWords(`${at[2]} ${at[1]} * * ${numbers.join(",")}`);
  return words === null ? undefined : `${words} ${zoneCity(zone)}`;
}

/** An effort level as the effort menu names it (`levelWord` in `@clawtrate/ui`): "high" is "High". */
export const levelName = (level: string): string =>
  level === "xhigh" ? "Extra high" : level.charAt(0).toUpperCase() + level.slice(1);

/** "send_file" as a person would read it: "Send file". */
const readable = (tool: string) => {
  const words = cleanText(tool.replace(/[_-]+/gu, " "), CARD_NAME_MAX_CHARS);
  return words === "" ? "Use a tool" : `${words[0]!.toUpperCase()}${words.slice(1)}`;
};

/**
 * What a card says the bot wants to do with one of the engine's tools, built from the call's own
 * input, cleaned and bounded: never the tool's bare title. What the engine says comes first and the
 * bot's own text last, so a long text hides none of it and no text reads on into the engine's words.
 * `known.botName`: the current name of the bot a message goes to, as the engine resolves it, or of
 * the bot another tool changes, such as `set_effort`; without it the bot is named as typed, or as "it".
 * `known.routineName`: the current name of the routine a change is for, which the input gives only
 * by id. `known.subscriptionName`: what Settings calls the subscription a bot moves to, which the
 * input gives only by id. `known.moves`: the bot isn't on that one yet; without it only the bot's
 * model changes. `known.program`: the program that picks where the call leaves the
 * model to it. `known.taskTitle`: the current title of the task `message_task` sends
 * to, as the engine has it.
 * `known.timeZone`: the engine's own time zone, for a card the engine itself makes (`when`).
 * `known.from`: the other computer a file `send_file` sends is on.
 * `known.asks`: whether a bot `make_bot` makes will ask before changes; it will when not given.
 */
export function engineToolPrompt(
  tool: string,
  input: Record<string, unknown>,
  known: {
    readonly botName?: string;
    readonly routineName?: string;
    readonly subscriptionName?: string;
    readonly moves?: boolean;
    readonly program?: string;
    readonly taskTitle?: string;
    readonly timeZone?: string;
    readonly asks?: boolean;
    readonly from?: string;
    /** With `message_bot`: how much of the chat it is sent from goes with it; absent for none. */
    readonly chat?: "whole" | "part";
  } = {},
): string {
  const kept = quoted(known.routineName);
  const routine = kept === undefined ? "a routine" : `the routine ${kept}`;
  switch (tool) {
    case "start_task":
      return joined(
        "Start a new task of its own",
        firstWords(input.title) ?? firstWords(input.message),
      );
    case "message_task": {
      const title = inQuotes(known.taskTitle);
      const to = title === undefined ? (quoted(input.task_id) ?? "a task") : `“${title}”`;
      return joined(`Send a message to its task ${to}`, firstWords(input.message));
    }
    case "message_bot": {
      const to = named(known.botName) ?? quoted(input.bot) ?? "a bot";
      const files = Array.isArray(input.files) ? input.files.length : 0;
      const goes = [
        ...(files === 0 ? [] : [`${files} file${files === 1 ? "" : "s"}`]),
        ...(known.chat === undefined
          ? []
          : [`${known.chat === "part" ? "part of " : ""}the conversation so far`]),
      ];
      const sent = goes.length === 0 ? "" : ` with ${goes.join(" and ")}`;
      return joined(`Message ${to}${sent}`, firstWords(input.message));
    }
    case "make_bot": {
      // The new bot takes its maker's agent, model and permissions: it asks first when that does.
      const name = quoted(input.name);
      const bot = name === undefined ? "Make a bot" : `Make a bot named ${name}`;
      const asks = known.asks === false ? "" : " that asks before changes";
      return joined(`${bot}${asks}`, firstWords(input.job));
    }
    case "set_bot_model": {
      // The program's own choice, which the call gives as "default" (`OWN_CHOICE` in the engine).
      const picked = input.model === "default";
      const model = picked
        ? `the model ${known.program ?? "its program"} picks`
        : (named(input.model) ?? "a model");
      const on = known.subscriptionName ?? named(input.subscription);
      const who = quoted(known.botName ?? input.bot) ?? "it";
      if (known.moves === true && on !== undefined) return `Move ${who} to ${on}, with ${model}`;
      const where = picked || on === undefined ? "" : ` on ${on}`;
      return `Change what ${who} runs on: ${model}${where}`;
    }
    case "sign_in_agent":
      // The engine says whose (`EngineServer.card`): the input's word for it is shown to no one.
      return "Open an agent's sign-in page on the bot's computer";
    case "remove_skill": {
      const skill = quoted(input.skill) ?? "it names";
      return input.restore === true ? `Put back its skill ${skill}` : `Remove its skill ${skill}`;
    }
    case "list_computers":
      return "List your computers";
    case "read_app_settings":
      return "Read the app's settings";
    case "change_app_setting":
      return "Change one of the app's settings";
    case "check_app_update":
      return "Look for an update of the app";
    case "open_voice_settings":
      return "Offer to open Voice settings";
    case "invite_someone":
      return "Offer to open Invite";
    case "read_usage":
      return "Read what was used and what is left";
    case "list_devices":
      return "List your paired devices";
    case "check_folder":
      return "Look whether macOS lets it read a folder of yours";
    case "connect_app":
      return "Look up whether Clawtrate can connect an app";
    case "check_for_update":
      return "Look for an update of Clawtrate";
    case "connect_computer_again":
      // The engine says which (`tools/asking.ts`): its input is an id, which says nothing to a person.
      return "Connect one of your computers again";
    case "rename_computer":
      // As connect_computer_again: the engine says which.
      return "Rename one of your computers";
    case "add_computer":
      return `Add ${quoted(input.computer) ?? "a computer"} to your computers`;
    case "remove_computer":
      // As connect_computer_again: the engine says which.
      return "Remove one of your computers";
    case "set_t3_code":
      return `Turn T3 Code ${input.on === false ? "off" : "on"} for your bots`;
    case "list_t3_threads":
      if (input.project === undefined) return "Check whether T3 Code is on";
      return `List the T3 Code threads in ${quoted(input.project) ?? "a project"}`;
    case "read_t3_thread":
      return `Read the T3 Code thread ${quoted(input.thread) ?? "it names"}`;
    case "send_to_t3_thread":
      return joined(
        `Send a message to the T3 Code thread ${quoted(input.thread) ?? "it names"}`,
        firstWords(input.message),
      );
    case "start_t3_thread":
      return joined(
        `Start a T3 Code thread in ${quoted(input.project) ?? "a project"}`,
        firstWords(input.message),
      );
    case "add_subscription": {
      const agent =
        input.agent === "claude" ? "Claude Code" : input.agent === "codex" ? "Codex" : undefined;
      const name = quoted(input.name);
      const head = agent === undefined ? "Add a subscription" : `Add a subscription of ${agent}`;
      return name === undefined ? head : `${head} named ${name}`;
    }
    case "schedule_check_in": {
      const name = quoted(input.name);
      const head = [
        name === undefined ? "Schedule a routine" : `Schedule a routine ${name}`,
        when(input, known.timeZone),
        input.new_task_each_time === true ? "a new task each time" : undefined,
      ].filter((part) => part !== undefined);
      return joined(head.join(", "), firstWords(input.text));
    }
    case "set_effort": {
      // The bot's own: `known.botName` is its name as it is now.
      const level = named(input.effort, CARD_LEVEL_MAX_CHARS);
      const who = named(known.botName);
      const head =
        who === undefined ? "Change how hard it thinks" : `Change how hard ${who} thinks`;
      return joined(head, level === undefined ? undefined : levelName(level));
    }
    case "send_file": {
      const from = named(known.from);
      return joined(
        `Send you the file ${quoted(input.path) ?? "it names"}${from ? ` from ${from}` : ""}`,
        firstWords(input.caption),
      );
    }
    case "pause_routine":
      return `Pause ${routine}`;
    case "remove_routine":
      return `Remove ${routine}`;
    case "resume_routine":
      return `Turn ${routine} back on`;
    case "change_routine_schedule":
      return joined(`Change when ${routine} runs`, newTimes(input));
    case "change_routine_message":
      return joined(`Change the message of ${routine}`, firstWords(input.message));
    // Never its words: the engine's own card shows the whole draft (`tools/asking.ts`).
    case "save_gmail_draft":
      return joined(readable(tool), firstWords(input.account));
    // Asked about only in real work from a private chat: elsewhere these run with no card.
    case "remember":
      return joined("Save a note", firstWords(input.text));
    case "forget":
      return joined("Forget a note", firstWords(input.item));
    case "replace_memory":
      return joined("Change a note to", firstWords(input.text));
  }
  const text = firstWords(Object.values(input).find((value) => firstWords(value)));
  return text === undefined
    ? `${readable(tool)}, with nothing given`
    : `${readable(tool)}: ${text}`;
}

/** A card's words for a call of the engine's tool: the engine's own when it gives any. */
export function engineCard(
  server: EngineServer,
  tool: string,
  input: Record<string, unknown>,
): string {
  return server.card?.(tool, input) ?? engineToolPrompt(tool, input);
}

/**
 * A card keeps at most this many characters of a text whose first words it shows: as long as the
 * longest message and routine text the engine's tools take (`MAX_ASKED_CHARS`). A longer text, such
 * as a long job for a new bot, is kept to here and said to be cut.
 */
export const CARD_TEXT_MAX_CHARS = 20_000;

const trimmed = (value: unknown) => (typeof value === "string" ? value.trim() : value);

/**
 * What a card for `tool` shows the first words of (`engineToolPrompt`), with all the task is told
 * for one that starts it: its title, a blank line, then its message. None for a name only. A
 * message to another bot is sent as given, and one to a task without the blanks at its ends.
 */
function wholeOf(tool: string, input: Record<string, unknown>): unknown {
  switch (tool) {
    case "start_task": {
      const { title } = input;
      const message = trimmed(input.message);
      if (firstWords(title) === undefined) return message;
      return typeof message === "string" ? `${String(title)}\n\n${message}` : title;
    }
    case "message_bot":
      return trimmed(input.message) === "" ? undefined : input.message;
    case "message_task":
      return trimmed(input.message);
    // Sent exactly as it is given.
    case "send_to_t3_thread":
    case "start_t3_thread":
      return input.message;
    case "change_routine_message":
      return input.message;
    case "save_gmail_draft":
      return input.account;
    case "make_bot":
      return input.job;
    case "send_file":
      return input.caption;
    case "schedule_check_in":
    case "remember":
      return input.text;
    case "forget":
      return input.item;
    case "replace_memory":
      return `${String(input.item)}\n\n${String(input.text)}`;
    case "set_bot_model":
    case "set_effort":
    case "pause_routine":
    case "remove_routine":
    case "resume_routine":
    case "change_routine_schedule":
    case "sign_in_agent":
    case "connect_computer_again":
    case "rename_computer":
      return undefined;
  }
  return Object.values(input).find((value) => firstWords(value));
}

/**
 * A character that may not show and that `cleanText` can leave in a card's words: an ignorable one,
 * such as a joiner or a variation selector, or the blank braille pattern. The app decides which of
 * them to write as their codes (`shownExactly` in `@clawtrate/core`).
 */
const MAY_NOT_SHOW = /[\p{Default_Ignorable_Code_Point}\u2800]/u;

/**
 * The whole text a card for a call of the engine's tool shows only the first words of, exactly as
 * the call gives it, up to `CARD_TEXT_MAX_CHARS` (`textCut` past it); undefined when the card's
 * words are that text as given, with nothing cut, folded into one line or left out, and it holds no
 * character that may not show. A card for a task with a title shows the title's words alone, so the
 * text has the title and the message.
 */
export function cardText(
  tool: string,
  input: Record<string, unknown>,
): { readonly text: string; readonly textCut?: true } | undefined {
  const given = wholeOf(tool, input);
  if (typeof given !== "string" || given === "") return undefined;
  if (firstWords(given) === given && !MAY_NOT_SHOW.test(given)) return undefined;
  if (given.length <= CARD_TEXT_MAX_CHARS) return { text: given };
  // Never half of a character written as two code units.
  const last = given.charCodeAt(CARD_TEXT_MAX_CHARS - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? CARD_TEXT_MAX_CHARS - 1 : CARD_TEXT_MAX_CHARS;
  return { text: given.slice(0, end), textCut: true };
}

/** The engine's tools whose card only the engine's owner may allow; anyone who may answer declines. */
const OWNER_ONLY_CARDS: ReadonlySet<string> = new Set([
  "sign_in_agent",
  "connect_computer_again",
  "rename_computer",
  "send_to_t3_thread",
  "start_t3_thread",
]);

/** What a card for a call of the engine's tool carries beside its words; undefined for nothing. */
export function cardDetails(
  tool: string,
  input: Record<string, unknown>,
): Pick<RequestEvent, "text" | "textCut" | "ownerOnly"> | undefined {
  const text = cardText(tool, input);
  return OWNER_ONLY_CARDS.has(tool) ? { ...text, ownerOnly: true } : text;
}
