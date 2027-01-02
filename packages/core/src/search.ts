// The gateway's part of the Cmd/Ctrl+K palette (docs/design/search.md): one
// request shape per source, all at `operator.read`. Each answer goes to the
// viewer that asked and nothing is kept here; the query is never logged.
//
// What each method matches, returns and leaves out is in
// docs/research/search.md.
import type { ChatServiceName } from "./chat-service.ts";
import type { ArchivedTask } from "./task-actions.ts";
import type { PersonShown } from "./types.ts";

/** The gateway's limit on a query (`sessions.search`); the palette's field stops there. */
export const MAX_SEARCH_QUERY_CHARS = 4_096;
/** Matches one message search asks for: the gateway's most (research §5). */
export const MESSAGE_SEARCH_LIMIT = 25;
/**
 * File names kept from one bot's reply, so the largest answer fits a web
 * viewer's result frame; the gateway itself stops at 500. Past it the answer
 * says how many it returned.
 */
export const MAX_FILE_HITS = 100;
/** A snippet as shown: the gateway sends at most 500 characters (research §4). */
export const MAX_SNIPPET_CHARS = 500;

export type MessageHit = {
  sessionKey: string;
  sessionId: string | null;
  messageId: string;
  botId: string;
  role: "user" | "assistant";
  /** On the engine, a routine's message: the person's role, sent by the routine and not by them. */
  routine?: true;
  /**
   * On the engine, the bot that sent a message in the person's place (`Message.fromBot`): another
   * bot's message, or a reply that came back from one.
   */
  fromBot?: string;
  /** A helper's answer in this team chat, null for its own task, absent on older engines. */
  teamAnswerIn?: string | null;
  /** With a team, who sent a person's message (`TranscriptItem.from`). */
  from?: PersonShown;
  /** On the engine, the service a person's message came through (`TranscriptItem.via`). */
  via?: ChatServiceName;
  /** On the engine, it isn't known who wrote it (`TranscriptItem.writerUnknown`). */
  writerUnknown?: true;
  timestamp: number | null;
  /**
   * As the gateway sent it, with no marks: the reply gives no matching ranges. A person's
   * message without the marker Clawtrate sends it with (`personSnippet`).
   */
  snippet: string;
  /** The snippet is the message's words as the chat draws them, with no Markdown to take out. */
  plain?: true;
  /** On the engine, in a settled chat: opened, it is reopened first (#5364). */
  settled?: true;
};

/**
 * On the engine, the last message a search read: it goes on with the ones sent before it. With
 * `words`, as it was read: for messages that hold each word, as none held them side by side.
 */
export type SearchedTo = { at: number; id: string; words?: true };

export type MessageSearch = {
  hits: MessageHit[];
  /** The matched tasks' titles from the reply's `sessions` rows, by key. */
  titles: Record<string, string>;
  /** The searched index holds more matches than were returned. */
  truncated: boolean;
  /** Part of the index was still catching up. */
  indexing: boolean;
  /** Tasks whose archived transcript content was not searched. */
  archivedExcluded: number;
  /** For an app that reads on, those tasks by key, so the parts of one search count each once. */
  excluded?: string[];
  /** For an app that reads on, how far it read, when there are older messages. */
  searchedTo?: SearchedTo;
  /** On the engine, the settled chats with the query in their name, for a search that asks. */
  settled?: ArchivedTask[];
  /** Where the next page of settled titles starts, independent of the message search. */
  settledNext?: SearchedTo;
};

export type RoutineHit = {
  id: string;
  name: string;
  description: string;
  botId: string;
  enabled: boolean;
};

export type RoutineSearch = {
  offset: number;
  routines: RoutineHit[];
  total: number | null;
  hasMore: boolean;
  nextOffset: number | null;
  /** The revision of the list this page was cut from, when the gateway gives one. */
  revision: string | null;
};

export type FileSearch =
  | {
      status: "searched";
      botId: string;
      /** File paths only: a matching folder is not a result. At most `MAX_FILE_HITS`. */
      paths: string[];
      /** File names the gateway returned, before `MAX_FILE_HITS`. */
      returned: number;
      /** The walk stopped at its limit of 500 names or 5,000 entries. */
      truncated: boolean;
    }
  /** The bot has no listed task whose root is established as its workspace. */
  | { status: "unverified"; botId: string }
  /** The gateway returned no root for the task, so nothing was searched. */
  | { status: "no-root"; botId: string }
  /**
   * On the engine, not searched: before it went the palette had moved to another query, ended its
   * searches or closed. Nothing to show.
   */
  | { status: "dropped"; botId: string }
  /**
   * On the engine, not searched: another folder read on the connection didn't finish in time for
   * this one to go (`FILE_SEARCH_WAIT_MS`). It may be tried again.
   */
  | { status: "unsent"; botId: string }
  /**
   * On the engine, not searched: there was no connection to send it on within
   * `FILE_SEARCH_WAIT_MS`. Said as the palette's offline line, never as another folder's wait.
   */
  | { status: "not-connected"; botId: string }
  /** On the engine, sent, and not answered within `FILE_SEARCH_WAIT_MS` of going. */
  | { status: "timed-out"; botId: string }
  /**
   * On the engine, sent, and its connection ended before the answer: never sent again. Said as the
   * palette's offline line, never as a refusal or a timeout.
   */
  | { status: "cut-off"; botId: string };

/**
 * On the engine, how long a file search may wait for its turn to go, and then, once it has gone,
 * for its answer: each counted on its own.
 */
export const FILE_SEARCH_WAIT_MS = 8_000;
