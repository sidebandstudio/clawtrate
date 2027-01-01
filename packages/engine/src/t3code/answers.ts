// What the engine asks T3 Code's command and reads back from it (#49). The arguments are fixed:
// each value the bot gives comes after `--`, or with `=` after its flag, so T3 Code's command never
// reads one as an option, whatever it begins with; a message goes on standard input as `-`. What
// T3 Code answers is read as data, and its error line is passed on without file paths.

import type { T3Watch } from "../wire/frames.ts";

/** The most threads a list gives the bot. */
export const T3_LISTED = 50;
/** The most of a thread's latest messages a read gives the bot. */
export const T3_READ_MESSAGES = 10;
/** A thread's id, a project's or a link is at most this long. */
export const T3_ID_CHARS = 512;
/** One error line of T3 Code's, as the bot is told it, at most. */
const ERROR_CHARS = 500;
/**
 * A project id no project has: T3 Code answers only once it is running and has looked. It refuses
 * it, or, taken for a path, gives the threads of a project that holds the folder it runs in.
 */
export const T3_NO_PROJECT = "00000000-0000-0000-0000-000000000000";

export const t3Args = {
  list: (project: string) => ["thread", "list", "--json", `--project=${project}`],
  show: (thread: string, messages: number) => [
    "thread",
    "show",
    "--json",
    `--messages=${messages}`,
    "--",
    thread,
  ],
  /** The message goes on standard input. */
  send: (thread: string) => ["thread", "send", "--json", "--", thread, "-"],
  /** The message goes on standard input. */
  start: (project: string) => ["thread", "start", "--json", "--", project, "-"],
} as const;

/** A thread as a list names it. */
export interface T3Listed {
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly status: string;
  readonly waiting: boolean;
  readonly updatedAt: string;
}

/** A thread as a read gives it. */
export interface T3Thread {
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly status: string;
  /** A question or an approval waits on the person there. */
  readonly waiting: boolean;
  /** What T3 Code says has become of its work; undefined for a state this engine doesn't know. */
  readonly heard: T3Watch | undefined;
  readonly archived: boolean;
  readonly updatedAt: string | undefined;
  /** The T3 Code its link names; undefined when it gives none. */
  readonly environment: string | undefined;
  /** The run its state is of. */
  readonly latestRunId: string | undefined;
  readonly messages: readonly {
    readonly role: string;
    readonly runId: string | undefined;
    readonly text: string;
  }[];
  readonly error: string | undefined;
}

/** What a send or a start was told. */
export interface T3Sent {
  readonly threadId: string;
  readonly runId: string | undefined;
  /** `answered`: T3 Code took the message as the answer to what it waited on there. */
  readonly delivery: "sent" | "queued" | "answered";
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

function json(stdout: string): unknown {
  try {
    return JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A list's threads, newest first; undefined for an answer that is no list of threads. */
export function listedOf(stdout: string): T3Listed[] | undefined {
  const all = json(stdout);
  if (!Array.isArray(all)) return undefined;
  const threads: T3Listed[] = [];
  for (const each of all) {
    if (!isObject(each)) return undefined;
    const threadId = text(each.threadId);
    if (threadId === undefined) return undefined;
    if (each.archivedAt !== undefined && each.archivedAt !== null) continue;
    threads.push({
      threadId,
      projectId: text(each.projectId) ?? "",
      title: typeof each.title === "string" ? each.title : "",
      status: text(each.status) ?? "unknown",
      waiting: each.waitingForInput === true,
      updatedAt: text(each.updatedAt) ?? "",
    });
  }
  // As T3 Code gives them, newest first; an equal time keeps its order.
  return threads
    .map((thread, at) => ({ thread, at }))
    .sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt) || a.at - b.at)
    .map(({ thread }) => thread);
}

/**
 * What each state T3 Code gives a thread says of its work. Its own `waiting` is work in the
 * background that still runs: only a request that is open waits for the person. A thread with no run
 * at all is `idle`, which says nothing of what was sent to it.
 */
const HEARD: ReadonlyMap<string, T3Watch> = new Map([
  ["preparing", "working"],
  ["queued", "working"],
  ["starting", "working"],
  ["running", "working"],
  ["waiting", "working"],
  ["completed", "finished"],
  ["failed", "failed"],
  ["interrupted", "stopped"],
  ["cancelled", "stopped"],
  ["rolled_back", "stopped"],
]);

/** Whether it says that the work is over, however it ended. */
export const isEnd = (heard: string): boolean => heard !== "working" && heard !== "waiting";

/**
 * What the thread's state says of one call. A message that waited behind the thread's work has its
 * own run (`runId`). T3 Code holds that run back only once the one before it failed, was stopped or
 * reached its limit, and the thread's state is then that earlier run's. So an end is the call's once
 * its run is the latest or has said something, or once the latest run finished: a run that finished
 * holds nothing back, so the message was worked on, however much a later run wrote since.
 */
export function heardOf(
  { heard, latestRunId, messages }: T3Thread,
  { outcome, runId }: { readonly outcome: string; readonly runId?: string },
): T3Watch | undefined {
  if (heard === undefined || !isEnd(heard) || outcome !== "queued" || runId === undefined)
    return heard;
  const began =
    latestRunId === runId ||
    heard === "finished" ||
    messages.some((each) => each.role === "assistant" && each.runId === runId);
  return began ? heard : "working";
}

/** The last thing T3 Code's agent said in the thread since it was last written to, if anything. */
export const lastSaid = ({ messages }: T3Thread): string | undefined =>
  messages
    .slice(messages.findLastIndex(({ role }) => role === "user") + 1)
    .findLast(({ role, text: said }) => role === "assistant" && said.trim() !== "")?.text;

/** A read's thread; undefined for an answer that is none. */
export function threadOf(stdout: string): T3Thread | undefined {
  const all = json(stdout);
  if (!isObject(all) || !isObject(all.thread)) return undefined;
  const { thread } = all;
  const threadId = text(thread.threadId);
  if (threadId === undefined) return undefined;
  const pending = typeof thread.pendingRequestCount === "number" ? thread.pendingRequestCount : 0;
  const link = typeof thread.link === "string" ? linkOf(thread.link) : undefined;
  const messages = Array.isArray(all.messages) ? all.messages.filter(isObject) : [];
  return {
    threadId,
    projectId: text(thread.projectId) ?? "",
    title: typeof thread.title === "string" ? thread.title : "",
    status: text(thread.status) ?? "unknown",
    waiting: pending > 0,
    heard: pending > 0 ? "waiting" : HEARD.get(String(thread.status)),
    archived: thread.archived === true,
    updatedAt: text(thread.updatedAt),
    environment: link?.environment ?? undefined,
    latestRunId: text(thread.latestRunId),
    messages: messages.map((each) => ({
      role: text(each.role) ?? "unknown",
      runId: text(each.runId),
      text: typeof each.text === "string" ? each.text : "",
    })),
    error: text(all.error),
  };
}

/** What a send or a start answered; undefined for an answer that is neither. */
export function sentOf(stdout: string): T3Sent | undefined {
  const all = json(stdout);
  if (!isObject(all)) return undefined;
  const threadId = text(all.threadId);
  if (threadId === undefined) return undefined;
  const runId = text(all.runId);
  if (all.delivery === "answered") return { threadId, runId, delivery: "answered" };
  return { threadId, runId, delivery: all.delivery === "queued" ? "queued" : "sent" };
}

/** A thread a link names, and the T3 Code it names: null for a link that names none. */
export interface T3Link {
  readonly threadId: string;
  readonly environment: string | null;
}

const V1 = "t3-thread://v1/";
const V2 = "t3-thread://v2/";
const HOSTED = "https://app.t3.codes/threads/";

/**
 * The thread a T3 Code link names, as T3 Code writes its links: its own link, `[title](link)` as it
 * prints one, or its hosted page. Undefined for anything else, which is taken as an id.
 */
export function linkOf(given: string): T3Link | undefined {
  const inMarkdown = /^\[[^\]]*\]\(([^()\s]+)\)$/u.exec(given.trim());
  const link = inMarkdown?.[1] ?? given.trim();
  if (link.startsWith(V1)) {
    const threadId = link.slice(V1.length);
    return threadId === "" ? undefined : { threadId, environment: null };
  }
  if (link.startsWith(V2)) {
    const path = link.slice(V2.length);
    const slash = path.indexOf("/");
    if (slash <= 0 || slash === path.length - 1) return undefined;
    return { environment: path.slice(0, slash), threadId: path.slice(slash + 1) };
  }
  if (link.startsWith(HOSTED)) {
    const parts = link.slice(HOSTED.length).split("/");
    if (parts.length !== 2 || parts.some((part) => part === "")) return undefined;
    try {
      return {
        environment: decodeURIComponent(parts[0]!),
        threadId: decodeURIComponent(parts[1]!),
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * T3 Code's own lines for a message that went nowhere: it isn't running, or it refused the message
 * whole. Any other line may come after the message got there, as when the connection dropped or the
 * command couldn't read the answer (`apps/server/src/cli/thread.ts` in T3 Code's repository).
 */
const NOTHING_SENT: readonly RegExp[] = [
  /^No running T3 Code server uses /u,
  /^No T3 Code project matches /u,
  /^Thread .+ was not found\.$/u,
  /^Thread .+ is archived and cannot receive messages\.$/u,
  /^The message is empty\.$/u,
];

/** Whether T3 Code's error line says that it isn't running. */
export const saysNotRunning = (line: string): boolean =>
  /^No running T3 Code server uses /u.test(line);

/** Whether T3 Code's error line says for sure that nothing was sent or started. */
export const saysNothingSent = (line: string): boolean =>
  NOTHING_SENT.some((each) => each.test(line));

/** Whether T3 Code's error line says that it is on and knows no `T3_NO_PROJECT`; any other doesn't. */
export const saysOn = (line: string): boolean =>
  line.startsWith(`No T3 Code project matches '${T3_NO_PROJECT}'.`);

/** Whether T3 Code's error line says that it has no such thread. */
export const saysNoThread = (line: string): boolean => /^Thread .+ was not found\.$/u.test(line);

/** A path in a line: from a `/` or `~/` that no word, `:` or `/` comes right before. */
const PATH = /(?<![\w:/.~-])~?\/[^\s'"`]*[^\s'"`.,;:)]/gu;

/** T3 Code's own error line, as it wrote it, with each file path left out. */
export function errorLine(stderr: string): string | undefined {
  const line = stderr
    .split("\n")
    .map((each) => each.trim())
    .find((each) => each !== "");
  if (line === undefined) return undefined;
  const clean = line.replace(PATH, "…").slice(0, ERROR_CHARS);
  return clean === "" ? undefined : clean;
}
