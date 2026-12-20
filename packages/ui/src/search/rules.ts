// The search rules apart from any screen (docs/design/search.md): when the gateway is asked and
// given up on, what a message reply's flags say, what "Search each bot for more" shows, why a
// result can't open, the status lines and the live region's words. The desktop's palette and the
// iPhone's search screen both read them from here.

import type { Bot, ClawtrateState, MessageHit, MessageSearch, Transcript } from "@clawtrate/core";
import { machineName } from "../format.ts";
import { messageOf } from "../message-words.ts";
import { findIn, plural, type IndexedLink } from "./match.ts";

/** Asked after typing pauses (search.md §6). */
export const PAUSE_MS = 250;
/** A request not answered in this long is given up. */
export const DEADLINE_MS = 8_000;
/** Rows a group shows before "Show all". */
export const FIRST_ROWS = 5;
/** Bots one "Search each bot for more" asks. */
export const EACH_BOTS = 24;
/** Requests one lane keeps in flight. */
export const POOL = 4;
/** Tasks the device's list keeps (`MAX_LISTED_TASKS`). */
export const LISTED = 500;
/** The live region speaks this long after the last source in view answers. */
export const SAY_AFTER_MS = 400;
/** The gateway's message search reported its index still catching up (`indexing`). */
export const INDEXING = "Some messages are still being indexed.";

/** The words both screens use for the same thing. */
export const SEARCH_WORDS = {
  tryAgain: "Try again",
  each: "Search each bot for more",
  tryAgainFor: (bot: string) => `Try again for ${bot}`,
  nextBots: (count: number) => `Search the next ${plural(count, "bot")}`,
  messagesFailed: (error: string) => `Couldn't search messages: ${error}.`,
  botFailed: (bot: string, error: string) => `${bot} · couldn't search: ${error}`,
  searching: "Searching…",
  nothing: (query: string) => `No results for “${query}”.`,
  notConnected: (sources: string, gateway: string) =>
    `${sources} weren't searched: ${gateway} isn't connected.`,
  /** On the engine: a bot's files not searched, as the connection's folder read didn't finish. */
  filesUnsent: (bot: string) =>
    `${bot}'s files weren't searched. Clawtrate was waiting for another folder.`,
  /** On the engine, offline: the machine by its name, never its address. */
  notConnectedOn: (on: string) =>
    `Messages and files weren't searched. Clawtrate isn't connected to ${on}.`,
  placeholder: "Search bots, tasks, messages, files, links, routines and settings",
  /** On the engine, which can't search routines yet (`asksRoutines`). */
  placeholderOnEngine: "Search bots, tasks, messages, files, links and settings",
  botsStale: "Couldn't load the gateway's bots. Showing the bots loaded before.",
  /** On the engine, the machine whose bots couldn't be loaded. */
  botsStaleOn: (on: string) => `Couldn't load the bots on ${on}. Showing the ones loaded before.`,
  tasksStale: "Couldn't load the task list. Titles in the tasks loaded before.",
  botsStaleStatus: "Couldn't load the gateway's bots. Searched the bots loaded before.",
  botsStaleStatusOn: (on: string) =>
    `Couldn't load the bots on ${on}. Searched the ones loaded before.`,
  tasksStaleStatus: "Couldn't load the task list. Searched the titles of the tasks loaded before.",
  opening: "Opening…",
  openLatest: "Open the task at its latest",
  loadFailed: (why: string) => `Couldn't load this conversation: ${why}.`,
} as const;

/**
 * Whether a search asks for routines: not on the engine, which can't search them yet, so there
 * it has no request, group, retry or words of its own (#2523). Told by the connection alone,
 * never by a refusal. A routine's messages in a task are still found among the messages.
 */
export const asksRoutines = (connection: { engine?: true | undefined }) =>
  connection.engine !== true;

/**
 * What a message reply says it left out, as lines: they change what its results mean, so they
 * stay. `archivedTranscriptsExcluded` counts listed tasks whose older transcript content is in
 * the gateway's cold archive (research §4), not archived tasks.
 */
export function replyFlags(reply: Pick<MessageSearch, "indexing" | "archivedExcluded">): string[] {
  return [
    ...(reply.indexing ? [INDEXING] : []),
    ...(reply.archivedExcluded > 0
      ? [`Older messages in ${plural(reply.archivedExcluded, "task")} weren't searched.`]
      : []),
  ];
}

/** `where`: on the engine, the machine asked ("this Mac"); a gateway is "the gateway". */
export class Deadline extends Error {
  constructor(where = "the gateway") {
    super(`${where} didn't answer in 8 seconds`);
  }
}

export const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function withDeadline<T>(promise: Promise<T>, where?: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Deadline(where)), DEADLINE_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** One bot asked by "Search each bot for more". */
export type EachBot = {
  botId: string;
  state: "queued" | "pending" | "done" | "failed";
  reply?: MessageSearch;
  error?: string;
};

/** The message search for one query, as a screen holds it. */
export type MessagesState =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "offline" }
  | { status: "failed"; error: string }
  | {
      status: "done";
      reply: MessageSearch;
      /** Keys in the task list when the results came. */
      listed: ReadonlySet<string>;
      /** Every bot asked so far, batch after batch, in the order asked. */
      each: { bots: EachBot[] } | null;
    };

/** Some of a reply's hits, under the line that goes with them. */
export type HitSection = {
  line: string | null;
  tone?: "danger";
  hits: MessageHit[];
  reply: MessageSearch;
};

/** An action row of Messages, and what it does. */
export type MessagesAction =
  | { kind: "retry"; key: "messages:retry"; label: string }
  | { kind: "each"; key: "messages:each"; label: string; bots: string[] }
  | { kind: "retry-bot"; key: string; label: string; botId: string }
  | { kind: "each-next"; key: "messages:each-next"; label: string; bots: string[] };

/** What Messages draws for the state of its search. */
export type MessagesGroup =
  | { drawn: "no" }
  | { drawn: "searching" }
  | {
      drawn: "yes";
      count: number;
      lines: string[];
      tone?: "danger";
      sections: HitSection[];
      actions: MessagesAction[];
      searching: boolean;
    };

/**
 * Messages for the state of its search, with `listed` the bots in view (F-562) in the rail's
 * order: the first search's hits, its lines, and "Search each bot for more" whenever its reply is
 * incomplete; once that has run, its bots' hits and lines, bot by bot (search.md §8).
 */
export function messagesGroup(
  messages: MessagesState,
  listed: readonly string[],
  botName: (id: string) => string,
): MessagesGroup {
  // Offline, nothing is drawn: the one status line says the search is offline.
  if (messages.status === "offline") return { drawn: "no" };
  if (messages.status === "idle" || messages.status === "searching") return { drawn: "searching" };
  if (messages.status === "failed")
    return {
      drawn: "yes",
      count: 0,
      lines: [SEARCH_WORDS.messagesFailed(messages.error)],
      tone: "danger",
      sections: [],
      actions: [{ kind: "retry", key: "messages:retry", label: SEARCH_WORDS.tryAgain }],
      searching: false,
    };
  const { reply, each } = messages;
  const incomplete = reply.truncated || reply.indexing || reply.archivedExcluded > 0;
  // Offered whenever the reply is incomplete and a bot is listed to ask, with or without
  // matches: with none, Messages is drawn as its heading and this action under the
  // nothing-found line.
  const eachAction: MessagesAction[] =
    incomplete && !each && listed.length > 0
      ? [
          {
            kind: "each",
            key: "messages:each",
            label: SEARCH_WORDS.each,
            bots: listed.slice(0, EACH_BOTS),
          },
        ]
      : [];
  if (each) {
    const notAsked = listed.filter((id) => !each.bots.some((bot) => bot.botId === id));
    const failed = each.bots.filter((bot) => bot.state === "failed");
    const running = each.bots.some((bot) => bot.state === "pending" || bot.state === "queued");
    // A bot's rows carry no line of their own, except a failure (with its Try again below)
    // and a bot whose index is still catching up. A bot that found nothing isn't named, nor one
    // still being searched: what the bots settled before it found stays meanwhile.
    const sections: HitSection[] = each.bots.flatMap((bot): HitSection[] => {
      const name = botName(bot.botId);
      if (bot.state === "pending" || bot.state === "queued") return [];
      if (bot.state === "failed")
        return [
          {
            line: SEARCH_WORDS.botFailed(name, bot.error ?? ""),
            tone: "danger" as const,
            hits: [],
            reply,
          },
        ];
      const r = bot.reply!;
      const flags = replyFlags(r);
      // A bot that found nothing isn't named, unless its reply says what it left out: then it
      // has its line and no rows, since its matches may be among what was left out.
      if (r.hits.length === 0 && flags.length === 0) return [];
      return [
        { line: flags.length ? `${name} · ${flags.join(" ")}` : null, hits: r.hits, reply: r },
      ];
    });
    // A message already found never vanishes for asking more: the first search's hits in
    // bots this pass did not ask (one out of view, F-562, or not asked yet) stay, and in a bot
    // whose own search failed.
    const answered = new Set(
      each.bots.filter((bot) => bot.state === "done").map((bot) => bot.botId),
    );
    const earlier = reply.hits.filter((hit) => !answered.has(hit.botId));
    if (earlier.length) sections.push({ line: null, hits: earlier, reply });
    // Nothing more is offered until every bot asked has answered.
    const actions: MessagesAction[] = running
      ? []
      : [
          ...failed.map((bot): MessagesAction => ({
            kind: "retry-bot",
            key: `messages:retry:${bot.botId}`,
            label: SEARCH_WORDS.tryAgainFor(botName(bot.botId)),
            botId: bot.botId,
          })),
          ...(notAsked.length
            ? [
                {
                  kind: "each-next" as const,
                  key: "messages:each-next" as const,
                  label: SEARCH_WORDS.nextBots(Math.min(EACH_BOTS, notAsked.length)),
                  bots: notAsked.slice(0, EACH_BOTS),
                },
              ]
            : []),
        ];
    return {
      drawn: "yes",
      count: sections.reduce((sum, section) => sum + section.hits.length, 0),
      lines: [],
      sections,
      actions,
      searching: running,
    };
  }
  return {
    drawn: "yes",
    count: reply.hits.length,
    // "No results" or a short list can be untrue while the gateway is still indexing.
    // With no match these are the search's own status lines instead (`searchStatus`).
    lines: reply.hits.length ? replyFlags(reply) : [],
    sections: [{ line: null, hits: reply.hits, reply }],
    actions: eachAction,
    searching: false,
  };
}

/** A reply's hits newest first: two bots' scores are not on one scale (search.md §8). */
export const newestFirst = (hits: readonly MessageHit[]): MessageHit[] =>
  [...hits].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

/** The title a message row names: the task list's, else the reply's `sessions` row's, else its key. */
export const hitTitle = (task: { title: string } | undefined, reply: MessageSearch, key: string) =>
  task?.title ?? reply.titles[key] ?? key;

/** A cell of a table's `| --- | :---: |` rule. */
const RULE_CELL = /^\s*:?-+:?\s*$/;
/** Text between two pipes that can be a cell: short, and no sentence ends inside it. */
const isCell = (text: string) => text.length <= 80 && !/[.!?]\s+\S/.test(text.trim());

/**
 * A snippet as plain text, the way the reply reads in the chat: a table's words without its pipes
 * and rules. A table is found from its rule, two cells or more, or from one row's end beside the
 * next one's start (`| |`, as the engine's one-line excerpt joins rows), then over the cells on
 * either side. Any other pipe is the text's own, as in `cat - | sort` or `a || b`.
 */
export function snippetText(snippet: string, cellGap = " "): string {
  const parts = snippet.replace(/\s+/g, " ").trim().split("|");
  const inner = (at: number) => at > 0 && at < parts.length - 1;
  const rule = (at: number) => inner(at) && RULE_CELL.test(parts[at]!);
  const table = parts.map(() => false);
  for (let at = 1; at < parts.length - 1; at++) {
    if (parts[at] !== " " && !(rule(at) && (rule(at - 1) || rule(at + 1)))) continue;
    for (let cell = at; inner(cell) && !table[cell] && isCell(parts[cell]!); cell--)
      table[cell] = true;
    for (let cell = at + 1; inner(cell) && !table[cell] && isCell(parts[cell]!); cell++)
      table[cell] = true;
  }
  let text = "";
  parts.forEach((part, at) => {
    // A pipe beside a table's cell is the table's; so is a rule's cell clipped at either end.
    const beside = table[at] || table[at - 1] || table[at + 1];
    // Between two cells, the gap between cells; between a cell and the words around the table, a
    // space.
    if (at > 0) text += table[at] && table[at - 1] ? CELL : table[at] || table[at - 1] ? " " : "|";
    text += beside && RULE_CELL.test(part) ? " " : part;
  });
  // Between two cells, `cellGap`; at either end, or beside an ellipsis the excerpt was cut at,
  // a space.
  return text
    .replace(/\s+/g, " ")
    .replace(CELLS, (gap, at: number, all: string) =>
      at === 0 ||
      at + gap.length === all.length ||
      /…\s*$/.test(all.slice(0, at)) ||
      all.startsWith("…", at + gap.length)
        ? " "
        : cellGap,
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** Where a table's pipe stood, while a snippet is read. */
const CELL = "\uE000";
/** A run of them, with the spaces around them. */
const CELLS = /[\s\uE000]*\uE000[\s\uE000]*/g;

/** Words before the match kept in a snippet that starts near it. */
const LEAD_CHARS = 24;
/** A match further in than this is cut to: about the first line of a phone's two-line row. */
const NEAR_CHARS = 60;

/**
 * A message's snippet in a result row, as plain text that starts near the match: no Markdown
 * marks (headings, emphasis, code, links, quotes, bullets, fences), a table's cells apart, and
 * the words long before the match cut to "…". The match is the query's first place, as `findIn`
 * finds it, else that of its first word found.
 */
export function plainSnippet(snippet: string, query: string): string {
  // Code keeps its exact text (`__init__`, `*args`): held apart while the marks around it go.
  const code: string[] = [];
  const hold = (body: string) => `\uE001${code.push(body.replace(/\s+/g, " ").trim()) - 1}\uE002`;
  const held = snippet
    .replace(/(`{3,}|~{3,})[\w-]*\s([^]*?)\s*\1/g, (_whole, _fence, body: string) => hold(body))
    .replace(/(`+)([^`]|[^`][^]*?[^`])\1(?!`)/g, (_whole, _ticks, body: string) => hold(body));
  const text = snippetText(stripMarkdown(held), " · ")
    .replace(/\uE001(\d+)\uE002/g, (_whole, at: string) => code[Number(at)] ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const words = query.trim().split(/\s+/).filter(Boolean);
  const at = [query.trim(), ...words]
    .map((each) => findIn(text, each)?.[0])
    .find((each) => each !== undefined);
  if (at === undefined || at <= NEAR_CHARS) return text;
  // From the start of a word, about LEAD_CHARS before the match.
  const from = text.indexOf(" ", at - LEAD_CHARS);
  if (from < 0 || from >= at) return text;
  return `… ${text.slice(from + 1).replace(/^…\s*/, "")}`;
}

/** A snippet's Markdown marks taken out, its words kept. */
function stripMarkdown(snippet: string): string {
  return (
    snippet
      // Fences, whole: their words stay.
      .replace(/(`{3,}|~{3,})[\w-]*/g, " ")
      // A picture or link: its words.
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      // A heading's marks.
      .replace(/(^|\s)#{1,6}(?=\s)/g, "$1")
      // A quote's mark, or a bullet: at the start, or alone before a capital, a figure, code or
      // a quote, as the excerpt's one line runs a list on ("Left - Clearing"); "a - b" stays.
      .replace(/^\s*(?:>|[-*+])\s+/, "")
      .replace(/(\s)(?:>|[-*+])\s+(?=[\p{Lu}\p{N}`"“'])/gu, "$1")
      // Bold, italics and struck words; code is held apart before this (`plainSnippet`), and a
      // code mark left over, its span cut by the excerpt, goes.
      .replace(/(\*\*|__|~~)(?=\S)([^]*?\S)\1/g, "$2")
      .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])/g, "$1$2")
      .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?![\w])/g, "$1$2")
      .replace(/`/g, "")
  );
}

export function dayAndTime(timestamp: number | null): string {
  if (timestamp === null) return "";
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A bot row's accessible name. */
export const botRowName = (bot: Pick<Bot, "name" | "theme">) =>
  `Bot ${bot.name}${bot.theme ? `, ${bot.theme}` : ""}`;

/** A task row's accessible name. */
export const taskRowName = (title: string, bot: string, when: string) =>
  `Task ${title}, ${bot}${when ? `, ${when}` : ""}`;

/** Who sent a message hit: the person, the bot, or a routine in the person's place. */
export type HitSender = MessageHit["role"] | "routine";
export const hitSender = (hit: Pick<MessageHit, "role" | "routine">): HitSender =>
  hit.routine ? "routine" : hit.role;

/** Who a message row says sent it: a bot by name, the person as "You" with the bot it went to. */
export const messageSender = (sender: HitSender, bot: string) =>
  sender === "routine" ? "Routine" : sender === "user" ? `You to ${bot}` : bot;

/** A message row's accessible name. */
export const messageRowName = (
  title: string,
  sender: HitSender,
  bot: string,
  timestamp: number | null,
  snippet: string,
) =>
  `Message in ${title}, from ${sender === "routine" ? "a routine" : sender === "user" ? `you to ${bot}` : bot}${timestamp !== null ? `, ${dayAndTime(timestamp)}` : ""}: ${snippet}`;

/** A link row's accessible name, and why it can't be handed over when it can't. */
export const linkRowName = (link: Pick<IndexedLink, "address" | "refused">, title: string) =>
  link.refused
    ? `Address ${link.address}, in ${title}. ${linkRefusedLine(link.refused)}`
    : `Link ${link.address}, in ${title}.`;

export const linkRefusedLine = (refused: string) =>
  `It can't be opened from Clawtrate: ${refused}.`;

/** What the app's announcer says once a message opened in its conversation. */
export const openedSaid = (
  title: string,
  sender: HitSender,
  bot: string,
  timestamp: number | null,
) =>
  `Opened ${title}, at ${sender === "routine" ? "the routine's message" : sender === "user" ? "the user message" : `${bot}'s reply`}${timestamp !== null ? ` of ${dayAndTime(timestamp)}` : ""}`;

/** For a task the list doesn't hold whose history lacks the message, why it can't open. */
export function unheldLine(
  state: Pick<ClawtrateState, "tasksByBot">,
  key: string,
  wasListed: boolean,
): string | null {
  if (
    Object.values(state.tasksByBot)
      .flat()
      .some((each) => each.key === key)
  )
    return null;
  return wasListed
    ? "This task is no longer in this device's task list."
    : `This task isn't in this device's task list, which keeps up to ${LISTED} tasks.`;
}

/**
 * The place a result names, checked against what the app keeps now; the line when it can't open.
 * A task the list doesn't hold, such as one a switch in Settings hides (F-563), is not refused
 * here: its history is read, and it opens only if that history holds the message (`unheldLine`).
 */
export function goneLine(
  state: Pick<ClawtrateState, "bots" | "tasksByBot">,
  botName: (id: string) => string,
  botId: string,
  key: string,
  sessionId: string | null,
): string | null {
  if (!state.bots.some((bot) => bot.id === botId))
    return `${botName(botId)} is no longer in this connection's list of bots.`;
  const task = Object.values(state.tasksByBot)
    .flat()
    .find((each) => each.key === key);
  if (task && sessionId !== null && task.sessionId !== null && task.sessionId !== sessionId)
    return "This task's conversation was replaced since the search. Search again.";
  return null;
}

/** A message result being opened: its task, its message, and what the list held when it came. */
export type OpeningHit = {
  key: string;
  botId: string;
  messageId: string;
  timestamp: number | null;
  sessionId: string | null;
  wasListed: boolean;
};

/** What reading the task's history found for a message result (search.md §9). */
export type OpeningOutcome =
  | { status: "open" }
  | { status: "gone" | "failed" | "earlier" | "missing"; line: string };

/**
 * A message opens only once its task's loaded history holds it (search.md §9), and only while
 * the task still holds the session the result came from. Null while the history is loading.
 * `drawn` is what the conversation draws of the history: a message it leaves out never opens.
 */
export function openingOutcome(
  state: Pick<ClawtrateState, "bots" | "tasksByBot" | "transcripts">,
  botName: (id: string) => string,
  open: OpeningHit,
  drawn: (transcript: Transcript) => Transcript,
  /** On the engine, the machine the history was asked of. */
  where = "the gateway",
): OpeningOutcome | null {
  const transcript = state.transcripts[open.key];
  if (!transcript || transcript.status === "loading") return null;
  const gone = goneLine(state, botName, open.botId, open.key, open.sessionId);
  if (gone) return { status: "gone", line: gone };
  if (transcript.status === "error")
    return {
      status: "failed",
      line: SEARCH_WORDS.loadFailed(transcript.error ?? `${where} refused`),
    };
  // The history read for this hit's own task, holding the message: only then does it open.
  if (transcript.sessionKey === open.key && messageOf(drawn(transcript), open.messageId))
    return { status: "open" };
  const unheld = unheldLine(state, open.key, open.wasListed);
  if (unheld) return { status: "gone", line: unheld };
  return notInPlace(transcript, open.timestamp);
}

/** The loaded history lacks the message: what its window establishes about why. */
function notInPlace(
  transcript: Transcript,
  timestamp: number | null,
): { status: "earlier" | "missing"; line: string } {
  const oldest = transcript.items.find((item) => item.timestamp !== null)?.timestamp ?? null;
  const earlier = transcript.hasMore && timestamp !== null && oldest !== null && timestamp < oldest;
  return {
    status: earlier ? "earlier" : "missing",
    line: earlier
      ? "This message is earlier than the 200 messages this conversation shows, so it can't be shown in place."
      : "This message isn't in the conversation's loaded messages.",
  };
}

/** A group's name, as its count of results is said. */
export const GROUP_WORD = {
  commands: ["command", "commands"],
  bots: ["bot", "bots"],
  tasks: ["task", "tasks"],
  messages: ["message", "messages"],
  files: ["file", "files"],
  links: ["link", "links"],
  routines: ["routine", "routines"],
  settings: ["setting", "settings"],
  themes: ["theme", "themes"],
} as const satisfies Record<string, readonly [string, string]>;

export type GroupId = keyof typeof GROUP_WORD;

/** What the drawing, the status lines and the live region read of a group. */
export type GroupFacts = {
  id: GroupId;
  name: string;
  /** Results it found; drawn after the name. */
  count: number;
  lines: readonly string[];
  tone?: "danger";
  sections: ReadonlyArray<{ line: string | null }>;
  actions: readonly unknown[];
};

/**
 * Only a group that found something is drawn, or one that failed or has more to search on
 * request. Without a result it shows no lines: it is there for its error or its action. A group
 * drawn without results carries only failures and what a reply left out: a bot's file search
 * that failed, with its retry; a bot whose own message search is still indexing.
 */
export const isDrawn = (group: GroupFacts) =>
  group.count > 0 ||
  group.tone === "danger" ||
  group.actions.length > 0 ||
  group.sections.some((section) => section.line !== null);

/**
 * The quiet lines of the search itself, under or above the results: a source still answering,
 * nothing found, what the message search left out when it found nothing (`firstReply`, before
 * "Search each bot for more"; beside matches they are Messages' own lines), a list that couldn't
 * be read where none of its rows matched, and offline. A group still searching isn't drawn until
 * it finds something. "No results" only where no group asked has failed: beside one that did,
 * its own line says what is known. `notSearched` names the gateway's sources this search asks,
 * or is null where it asks none.
 */
export function searchStatus(at: {
  query: string;
  pending: boolean;
  groups: readonly Pick<GroupFacts, "id" | "count" | "tone">[];
  firstReply: MessageSearch | null;
  discoveryFailed: boolean;
  connected: boolean;
  notSearched: string | null;
  gatewayName: string;
  /** On the engine, the machine searched. */
  where?: string | undefined;
}): string[] {
  if (!at.query) return [];
  const found = at.groups.reduce((sum, group) => sum + group.count, 0);
  const failed = at.groups.some((group) => group.tone === "danger");
  const unshown = at.firstReply && at.firstReply.hits.length === 0 ? replyFlags(at.firstReply) : [];
  // A list that couldn't be read is still said where none of its rows matched, as a status line
  // in its own words: what was searched is the list loaded before. Beside a match it is the
  // group's own line.
  const stale = at.discoveryFailed
    ? at.groups.flatMap((group) =>
        group.count > 0
          ? []
          : group.id === "bots"
            ? [
                at.where === undefined
                  ? SEARCH_WORDS.botsStaleStatus
                  : SEARCH_WORDS.botsStaleStatusOn(at.where),
              ]
            : group.id === "tasks"
              ? [SEARCH_WORDS.tasksStaleStatus]
              : [],
      )
    : [];
  return [
    at.pending
      ? SEARCH_WORDS.searching
      : found === 0 && !failed
        ? SEARCH_WORDS.nothing(at.query)
        : "",
    ...(at.pending ? [] : unshown),
    ...stale,
    at.connected || at.notSearched === null
      ? ""
      : at.where === undefined
        ? SEARCH_WORDS.notConnected(at.notSearched, at.gatewayName)
        : SEARCH_WORDS.notConnectedOn(at.where),
  ].filter(Boolean);
}

/** The live region's words, drawn from the same groups and lines as the list (search.md §12). */
export function announcement(drawn: readonly GroupFacts[], status: readonly string[]): string {
  const found = drawn.filter((group) => group.count > 0);
  const total = found.reduce((sum, group) => sum + group.count, 0);
  const counts = found.map((group) =>
    plural(group.count, GROUP_WORD[group.id][0], GROUP_WORD[group.id][1]),
  );
  // Then each drawn group's own lines, as the screen shows them: a source that failed, a bot
  // that failed (Files' lines, Messages' per-bot lines), and what a reply left out.
  return [
    total > 0 ? `${plural(total, "result")}: ${counts.join(", ")}.` : "",
    ...drawn.flatMap((group) =>
      group.tone === "danger"
        ? [`${group.name} couldn't be searched.`]
        : [
            ...group.lines,
            ...group.sections.flatMap((section) => (section.line ? [section.line] : [])),
          ],
    ),
    ...status,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Where the palette searches, as its lines name it: on the engine, the machine by its name ("your
 * machine" until it gives one), from the host's own mode before the engine's first welcome too;
 * undefined for a gateway.
 */
export const searchPlace = (
  connection: { engine?: true | undefined; computer?: string | undefined },
  hostOnEngine: boolean,
): string | undefined =>
  connection.engine === true || hostOnEngine ? machineName(connection) : undefined;
