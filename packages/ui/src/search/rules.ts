// The search rules apart from any screen (docs/design/search.md): when the gateway is asked and
// given up on, what a message reply's flags say, what "Search each bot for more" shows, why a
// result can't open, the status lines and the live region's words. The desktop's palette and the
// iPhone's search screen both read them from here.

import {
  standsAt,
  type Bot,
  type ClawtrateState,
  type MessageHit,
  type MessageSearch,
  type SearchedTo,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { dayOfMonth, machineName } from "../format.ts";
import { messageOf } from "../message-words.ts";
import { writtenBy, writtenByInside } from "../whose.ts";
import { plural, type IndexedLink } from "./match.ts";

/** Asked after typing pauses (search.md §6). */
export const PAUSE_MS = 250;
/** A request not answered in this long is given up. */
export const DEADLINE_MS = 8_000;
/**
 * How many parts of a search on the engine are read before the person is asked: each part reads up
 * to 10,000 messages (`SEARCH_PAGES`), or fewer when it finds 25 sooner.
 */
export const SEARCH_PARTS = 10;
/** Rows a group shows before "Show all". */
export const FIRST_ROWS = 5;
/** Bots one "Search each bot for more" asks. */
export const EACH_BOTS = 24;
/** Requests one lane keeps in flight. */
export const POOL = 4;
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
  /** On the engine, how far back the messages were read, when older ones weren't. */
  searchedBack: (day: string) => `Searched back to ${day}.`,
  nothingBack: (day: string) => `Nothing found back to ${day}.`,
  older: "Search older messages",
  /** In the place of that action, once a search for older ones has read them all. */
  searchedAll: "Searched all messages.",
  nothingInAll: "Nothing found in any message.",
  nothing: (query: string) => `No results for “${query}”.`,
  notConnected: (sources: string, gateway: string) =>
    `${sources} weren't searched: ${gateway} isn't connected.`,
  /** On the engine: a bot's files not searched, as the connection's folder read didn't finish. */
  filesUnsent: (bot: string) =>
    `${bot}'s files weren't searched. Clawtrate was waiting for another folder.`,
  /** A bot's files searched in part: the walk stopped, or found more than are listed (#7327). */
  filesCut: (bot: string) => `Not all of ${bot}'s files were searched.`,
  /** On the engine, offline: the machine by its name, never its address. */
  notConnectedOn: (on: string, sources = "Messages and files") =>
    `${sources} weren't searched. Clawtrate isn't connected to ${on}.`,
  /** With several computers, whose bots and chats are found by name everywhere (#7325). */
  onlyOn: (on: string, sources = "messages and files") => `Only ${sources} on ${on} were searched.`,
  placeholder: "Search bots, tasks, messages, files, links, routines and settings",
  /** On the engine, which can't search routines yet (`asksRoutines`). */
  placeholderOnEngine: "Search bots, tasks, messages, files, links and settings",
  /** On an engine that keeps apps. */
  placeholderWithApps: "Search bots, apps, tasks, messages, files, links and settings",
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
  /** After the bot or sender of a result in a settled chat, and after its title as it is read. */
  settled: "Settled",
  settledTitle: (title: string) => `${title}, settled`,
  moreSettled: "Show more settled chats",
  settledFailed: "Couldn't load more settled chats.",
  /** The person's saved answers, listed by the button beside the field. */
  savedLoading: "Loading saved answers…",
  savedNone: "No saved answers yet. Choose Save answer from a reply’s More menu.",
  /** On a device that can only read. */
  savedNoneHere: "No saved answers yet.",
  savedFailed: "Couldn't load saved answers.",
  moreSaved: "Show more saved answers",
  remove: "Remove",
  putBack: "Put back",
  removed: "Removed from saved answers.",
  notRemoved: "Couldn't remove this answer.",
  notPutBack: "Couldn't put this answer back.",
  /** A saved answer read in Search, as its chat can't show it, and why. */
  readSaved: "Read answer",
  savedNotShown: "The chat can't show this answer in place, so you can read it here.",
  savedShut: "You can't reopen this chat, so you can read its answer here.",
  /** After why its chat didn't open. */
  savedReadHere: "You can read its answer here.",
  /** Its computer isn't connected: what Search had read stays, and says so. */
  savedAway: (on: string) =>
    `Clawtrate isn't connected to ${on}. Its chat opens once it is connected again.`,
  savedListAway: (on: string) =>
    `Clawtrate isn't connected to ${on}. These are the saved answers it last sent.`,
  answerLoading: "Loading the answer…",
  answerFailed: "Couldn't load the rest of this answer.",
  answerAway: (on: string) => `The rest is on ${on}, which isn't connected.`,
  answerGone: "This answer isn't saved any more.",
  moreOfAnswer: "Show more of this answer",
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
  /** What refreshes found in it since it was asked, which its own reply can lack. */
  added?: MessageSearch | undefined;
  error?: string;
};

/**
 * The parts of a search after its first, and whether the next is on its way. `asked`: how many
 * there were when the person first asked for older ones.
 */
export type SearchedOlder = { replies: MessageSearch[]; reading: boolean; asked?: number };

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
      /** On the engine, what was read after `reply`, older each time, and whether more is on its way. */
      older?: SearchedOlder;
      settledMore?: "loading" | "failed" | null;
      /** New rows above the phone's cut since the last change of query. */
      added?: number;
    };

const hitKey = (hit: MessageHit) => `${hit.sessionKey}:${hit.messageId}`;

/** Every message found so far, wherever it is drawn. */
const known = (now: MessagesState) =>
  new Set(
    now.status !== "done"
      ? []
      : [
          now.reply,
          ...(now.older?.replies ?? []),
          ...(now.each?.bots.flatMap((bot) => bot.reply ?? []) ?? []),
        ].flatMap((page) => page.hits.map(hitKey)),
  );

/** Where a search reads on. A page belongs in the list only while the list still ends where it starts. */
export const readTo = (now: { reply: MessageSearch; older?: SearchedOlder }) =>
  (now.older?.replies.at(-1) ?? now.reply).searchedTo;

type Refresh = { first: MessageSearch; replies: MessageSearch[] };

/** Reads from the newest message down to one already found. */
export async function readRefresh(
  now: () => MessagesState,
  read: (after?: SearchedTo) => Promise<MessageSearch | null>,
): Promise<Refresh | null> {
  const first = await read();
  if (!first) return null;
  const replies: MessageSearch[] = [];
  let page = first;
  while (page.searchedTo && replies.length + 1 < SEARCH_PARTS) {
    const held = known(now());
    if (page.hits.some((hit) => held.has(hitKey(hit)))) break;
    const next = await read(page.searchedTo);
    if (!next) return null;
    replies.push(next);
    page = next;
  }
  return { first, replies };
}

/**
 * Whether a search stopped before it got to this message. The engine reads by time and id, newest
 * first; one without a cursor shows how far it got only by the last message it found.
 */
function beyond(hit: MessageHit, read: MessageSearch) {
  if (!read.truncated) return false;
  const last = read.hits.at(-1);
  const at = read.searchedTo?.at ?? last?.timestamp;
  const id = read.searchedTo?.id ?? last?.messageId;
  return (
    at == null ||
    hit.timestamp === null ||
    hit.timestamp < at ||
    (hit.timestamp === at && hit.messageId < id!)
  );
}

/** As far as the fresh pages reach they are the truth; what lies beyond them stays as it was. */
export function refreshedMessages(
  now: MessagesState,
  { first, replies }: Refresh,
  listed: ReadonlySet<string>,
): MessagesState {
  const older = first.searchedTo && { replies, reading: false };
  const fresh = wholeReply(first, older);
  const held = known(now);
  // A message refresh reads only the first page of titles. Once we have asked
  // for more, keep the titles and their cursor together, even across a gap in messages.
  const settledMore = now.status === "done" ? now.settledMore : undefined;
  const titles = now.status === "done" && settledMore !== undefined ? now.reply : first;
  const withTitles = (page: MessageSearch) => {
    const reply = { ...page };
    if (titles.settled) reply.settled = titles.settled;
    if (titles.settledNext) reply.settledNext = titles.settledNext;
    else delete reply.settledNext;
    return reply;
  };
  // Nothing in common: there may be a gap between the two, so the list starts over.
  if (
    now.status !== "done" ||
    ((older || !fresh.truncated) && !fresh.hits.some((hit) => held.has(hitKey(hit))))
  )
    return {
      status: "done",
      reply: withTitles(first),
      listed,
      each: null,
      ...(older && { older }),
      ...(settledMore !== undefined && { settledMore }),
    };

  const found = new Map(fresh.hits.map((hit) => [hitKey(hit), hit]));
  const update = (page: MessageSearch): MessageSearch => ({
    ...page,
    titles: { ...page.titles, ...fresh.titles },
    hits: page.hits.flatMap((hit) => found.get(hitKey(hit)) ?? (beyond(hit, fresh) ? hit : [])),
  });
  // Past the list's own end, a message comes with the page that reads on from there.
  const end = readTo(now) && wholeReply(now.reply, now.older);
  const added = fresh.hits.filter((hit) => !held.has(hitKey(hit)) && !(end && beyond(hit, end)));
  const reply = update({
    ...(older || now.older ? now.reply : first),
    hits: now.reply.hits,
    titles: now.reply.titles,
  });
  return {
    ...now,
    reply: withTitles({ ...reply, hits: [...added, ...reply.hits] }),
    listed: new Set([...now.listed, ...listed]),
    added: (now.added ?? 0) + added.length,
    ...(now.older && { older: { ...now.older, replies: now.older.replies.map(update) } }),
    each: now.each && {
      bots: now.each.bots.map((bot) => ({
        ...bot,
        ...(bot.reply && { reply: update(bot.reply) }),
        added: {
          ...fresh,
          hits: [
            ...fresh.hits.filter((hit) => hit.botId === bot.botId),
            ...(bot.added?.hits.filter((hit) => !found.has(hitKey(hit)) && beyond(hit, fresh)) ??
              []),
          ],
        },
      })),
    },
  };
}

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
      partial?: boolean;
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
  const { reply, each, older } = messages;
  // What it left out is the search's own line then, once it has read on (`searchStatus`).
  if (older)
    return {
      drawn: "yes",
      count: reply.hits.length,
      lines: [],
      sections: [{ line: null, hits: reply.hits, reply }],
      actions: [],
      searching: false,
    };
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
      const added = bot.added?.hits ?? [];
      const held = new Set(added.map(hitKey));
      const r = {
        ...bot.reply!,
        hits: [...added, ...bot.reply!.hits.filter((hit) => !held.has(hitKey(hit)))],
        titles: { ...bot.reply!.titles, ...reply.titles },
      };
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
      partial: running || actions.length > 0 || each.bots.some((bot) => bot.reply?.truncated),
      lines: [],
      sections,
      actions,
      searching: running,
    };
  }
  return {
    drawn: "yes",
    count: reply.hits.length,
    partial: reply.truncated,
    // "No results" or a short list can be untrue while the gateway is still indexing.
    // With no match these are the search's own status lines instead (`searchStatus`).
    lines: reply.hits.length ? replyFlags(reply) : [],
    sections: [{ line: null, hits: reply.hits, reply }],
    actions: eachAction,
    searching: false,
  };
}

/**
 * What a search that reads on found in the parts after its first: the last group of all, so that
 * nothing moves while they come. Null while there is nothing to draw.
 */
export type OlderGroup = {
  name: string;
  count: number;
  /** What it found by itself, part after part. */
  sections: HitSection[];
  /**
   * Once it stopped with older messages left: how far it got and the way to go on, which both stay
   * where they are from then on, and under them what the person asked for found. With all read the
   * line is empty, and the action's own row says so.
   */
  below: {
    line: string;
    action: { label: string; after: SearchedTo | null };
    sections: HitSection[];
  } | null;
  /** It is still reading by itself, which the search's own line says. */
  searching: boolean;
  /** It is reading what the person asked for, which its action says. */
  reading: boolean;
};

export function olderGroup(messages: MessagesState): OlderGroup | null {
  if (messages.status !== "done" || messages.each || !messages.older) return null;
  const { reply, older } = messages;
  const { asked, reading, replies } = older;
  const section = (part: MessageSearch): HitSection => ({
    line: null,
    hits: part.hits,
    reply: part,
  });
  const count = replies.reduce((sum, part) => sum + part.hits.length, 0);
  const none = count + reply.hits.length === 0;
  const to = readTo(messages);
  const below = asked !== undefined || (!reading && to !== undefined);
  const searching = reading && asked === undefined;
  if (count === 0 && !below && !searching) return null;
  return {
    name: reply.hits.length > 0 ? "Older messages" : "Messages",
    count,
    sections: replies.slice(0, asked).map(section),
    below: below
      ? {
          line: to ? SEARCH_WORDS[none ? "nothingBack" : "searchedBack"](longDay(to.at)) : "",
          action: reading
            ? { label: SEARCH_WORDS.searching, after: null }
            : to
              ? { label: SEARCH_WORDS.older, after: to }
              : { label: SEARCH_WORDS[none ? "nothingInAll" : "searchedAll"], after: null },
          sections: asked === undefined ? [] : replies.slice(asked).map(section),
        }
      : null,
    searching,
    reading: reading && asked !== undefined,
  };
}

/** Every part of a search so far as one reply. */
export function wholeReply(first: MessageSearch, older?: SearchedOlder): MessageSearch {
  if (older === undefined) return first;
  const parts = [first, ...older.replies];
  const { searchedTo, truncated } = parts.at(-1)!;
  const excluded = [...new Set(parts.flatMap((part) => part.excluded ?? []))];
  return {
    hits: parts.flatMap((part) => part.hits),
    titles: Object.assign({}, ...parts.map((part) => part.titles)),
    truncated,
    indexing: false,
    archivedExcluded: excluded.length,
    excluded,
    ...(searchedTo && { searchedTo }),
  };
}

/** A day in full, with its year when that isn't this one. */
function longDay(at: number): string {
  const day = new Date(at);
  const other = day.getFullYear() !== new Date().getFullYear();
  return day.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    ...(other && { year: "numeric" }),
  });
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
 * A snippet cut from a message as it was written (`MessageHit.plain` is not set, as from an older
 * engine) as plain text, the way the reply reads in the chat: a table's words without its pipes
 * and rules. A table is found from its rule, two cells or more, or from one row's end beside the
 * next one's start (`| |`, as the engine's one-line excerpt joins rows), then over the cells on
 * either side. Any other pipe is the text's own, as in `cat - | sort` or `a || b`.
 */
export function snippetText(snippet: string): string {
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
    if (at > 0) text += table[at] || table[at - 1] ? " " : "|";
    text += beside && RULE_CELL.test(part) ? " " : part;
  });
  return text.replace(/\s+/g, " ").trim();
}

export function dayAndTime(timestamp: number | null): string {
  if (timestamp === null) return "";
  return dayOfMonth(timestamp);
}

/** A bot row's accessible name. */
export const botRowName = (bot: Pick<Bot, "name" | "theme">) =>
  `Bot ${bot.name}${bot.theme ? `, ${bot.theme}` : ""}`;

/** A task row's accessible name. */
export const taskRowName = (title: string, bot: string, when: string) =>
  `Task ${title}, ${bot}${when ? `, ${when}` : ""}`;

/**
 * Who sent a message hit: the person, the bot, a routine in the person's place, or another bot in
 * it (`MessageHit.fromBot`), named by `name` as the chat names it. A message the task's own bot sent
 * is that bot's. Without `name`, another bot's message is the person's role. With a team, someone
 * else is named as the chat names them, `inside` a sentence too, and so is the `account` a message
 * from Slack or Discord came from. `unknown`: it isn't known who wrote it.
 */
export type HitSender =
  | MessageHit["role"]
  | "routine"
  | "unknown"
  | { name: string; inside: string; account?: true };
export const hitSender = (
  hit: Pick<
    MessageHit,
    "role" | "routine" | "fromBot" | "botId" | "from" | "via" | "writerUnknown"
  >,
  name?: (id: string) => string,
): HitSender => {
  if (hit.routine) return "routine";
  if (hit.fromBot === hit.botId) return "assistant";
  if (hit.fromBot !== undefined && name !== undefined) {
    const bot = name(hit.fromBot);
    return { name: bot, inside: bot };
  }
  if (hit.writerUnknown) return "unknown";
  const by = hit.role === "user" ? writtenBy(hit) : null;
  if (by === null) return hit.role;
  return { name: by, inside: writtenByInside(hit)!, ...(hit.via && { account: true as const }) };
};

/**
 * Who a message row says sent it: a bot by name, and the person, as "You", someone else or another
 * bot with the bot it went to.
 */
export const messageSender = (sender: HitSender, bot: string) =>
  typeof sender === "object"
    ? `${sender.name} to ${bot}`
    : sender === "routine"
      ? "Routine"
      : sender === "user"
        ? `You to ${bot}`
        : sender === "unknown"
          ? `Message to ${bot}`
          : bot;

/** A message row's accessible name. */
export const messageRowName = (
  title: string,
  sender: HitSender,
  bot: string,
  timestamp: number | null,
  snippet: string,
) =>
  `Message in ${title}, ${sender === "unknown" ? "" : "from "}${typeof sender === "object" ? `${sender.inside} to ${bot}` : sender === "routine" ? "a routine" : sender === "user" ? `you to ${bot}` : sender === "unknown" ? `to ${bot}` : bot}${timestamp !== null ? `, ${dayAndTime(timestamp)}` : ""}: ${snippet}`;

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
  `Opened ${title}, at ${typeof sender === "object" ? (sender.account ? `the message from ${sender.inside}` : `${sender.inside}'s message`) : sender === "routine" ? "the routine's message" : sender === "user" ? "the user message" : sender === "unknown" ? "the message" : `${bot}'s reply`}${timestamp !== null ? ` of ${dayAndTime(timestamp)}` : ""}`;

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
    : "This task isn't in this device's task list.";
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

/** The item of the record that holds `messageId`: by its own id, its row's, or a bubble's. */
export function itemOf(
  transcript: Transcript | undefined,
  messageId: string,
): TranscriptItem | undefined {
  return transcript?.items.find(
    (item) =>
      item.id === messageId ||
      item.messageId === messageId ||
      item.blocks.some((block) => block.kind === "text" && block.messageId === messageId),
  );
}

/**
 * A message opens only once its task's loaded history holds it (search.md §9), and only while
 * the task still holds the session the result came from. Null while the history is loading, and
 * while what is held is from before and its first fresh page hasn't come (`Transcript.behind`).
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
  if (!transcript || transcript.status === "loading" || transcript.behind) return null;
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

/** Said of a message the conversation doesn't show, as one removed since. */
export const MISSING = "This message isn't in the conversation's loaded messages.";

/** The loaded history lacks the message: what its window establishes about why. */
function notInPlace(
  transcript: Transcript,
  timestamp: number | null,
): { status: "earlier" | "missing"; line: string } {
  const first = transcript.items.find((item) => item.timestamp !== null);
  const oldest = first ? standsAt(first) : null;
  const earlier = transcript.hasMore && timestamp !== null && oldest !== null && timestamp < oldest;
  return {
    status: earlier ? "earlier" : "missing",
    line: earlier
      ? "This message is earlier than the 200 messages this conversation shows, so it can't be shown in place."
      : MISSING,
  };
}

/** A group's name, as its count of results is said. */
export const GROUP_WORD = {
  commands: ["command", "commands"],
  bots: ["bot", "bots"],
  apps: ["app", "apps"],
  tasks: ["task", "tasks"],
  messages: ["message", "messages"],
  older: ["older message", "older messages"],
  files: ["file", "files"],
  links: ["link", "links"],
  routines: ["routine", "routines"],
  settings: ["setting", "settings"],
  themes: ["theme", "themes"],
  saved: ["saved answer", "saved answers"],
} as const satisfies Record<string, readonly [string, string]>;

export type GroupId = keyof typeof GROUP_WORD;

/** What the drawing, the status lines and the live region read of a group. */
export type GroupFacts = {
  id: GroupId;
  name: string;
  /** Results it found; drawn after the name. */
  count: number;
  partial?: boolean;
  lines: readonly string[];
  tone?: "danger";
  sections: ReadonlyArray<{ line: string | null }>;
  actions: readonly unknown[];
};

/**
 * Only a group that found something is drawn, or one that failed or has more to search on
 * request. Without a result it shows no lines: it is there for its error or its action. A group
 * drawn without results carries only failures and what a reply left out: a bot's file search
 * that failed, with its retry, or stopped early; a bot whose own message search is still indexing.
 */
export const isDrawn = (group: GroupFacts) =>
  group.count > 0 ||
  group.tone === "danger" ||
  group.actions.length > 0 ||
  (group.lines.length > 0 && (group.id === "older" || group.id === "files")) ||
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
  /** That is all a search that reads on found by itself: what it left out is said here in any case. */
  readsOn?: boolean;
  /** The last group says itself how far such a search got, with nothing found too. */
  saysHowFar?: boolean;
  discoveryFailed: boolean;
  connected: boolean;
  notSearched: string | null;
  gatewayName: string;
  /** On the engine, the machine searched. */
  where?: string | undefined;
  /** There are other computers, whose messages and files this search asks nobody for. */
  others?: boolean;
}): string[] {
  if (!at.query) return [];
  const found = at.groups.reduce((sum, group) => sum + group.count, 0);
  const failed = at.groups.some((group) => group.tone === "danger");
  const unshown =
    at.firstReply && (at.readsOn || at.firstReply.hits.length === 0)
      ? replyFlags(at.firstReply)
      : [];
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
      : found === 0 && !failed && !at.saysHowFar
        ? SEARCH_WORDS.nothing(at.query)
        : "",
    ...(at.pending ? [] : unshown),
    ...stale,
    // Offline, the line below says that nothing was searched here either.
    at.others && at.where !== undefined && at.connected && !at.pending
      ? SEARCH_WORDS.onlyOn(at.where)
      : "",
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
  const partial = drawn.some((group) => group.partial);
  const counts = found.map(
    (group) =>
      (group.partial ? "at least " : "") +
      plural(group.count, GROUP_WORD[group.id][0], GROUP_WORD[group.id][1]),
  );
  // Then each drawn group's own lines, as the screen shows them: a source that failed, a bot
  // that failed (Files' lines, Messages' per-bot lines), and what a reply left out.
  return [
    total > 0
      ? `${partial ? "At least " : ""}${plural(total, "result")}: ${counts.join(", ")}.`
      : "",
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
