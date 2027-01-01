// The Files tab on the engine: the files a bot changed in a task, its own folder, and a file of
// either; and the files the composer's "@" offers. A name is shown as the engine gives it and its
// path only ever goes back; each read stays on the connection it began on.
import {
  fromBase64,
  gatewayStamp,
  CHANGED_WHILE_CHOOSING,
  MAX_INSERT_CHARS,
  MAX_TRANSFER_BYTES,
  sameStamp,
  sha256Hex,
  typedMarks,
  utf8Strict,
  type FileFacts,
  type FileKind,
  type FileRead,
  type GatewayStamp,
  type MenuRow,
  type TaskFile,
  type WorkFilePlace,
  type WorkspaceEntry,
} from "@clawtrate/core";
import {
  FILE_CHANGED_DURING_READ as CHANGED_WHILE_READ,
  FILE_GONE,
  FILE_NOT_ALLOWED,
  FILE_UNREADABLE,
  type FolderEntry,
  type FolderFilePiece,
  type TaskChangedFile,
} from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import type { EngineClock } from "../clock.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { fileTooLarge } from "./files.ts";

/**
 * Holds a read to the connection it began on: after each wait, it goes on only if that is still it.
 * One begun before its engine answered is held to the engine that answers that same connect.
 */
export function holdHere(client: EngineClient): () => void {
  let stamp = gatewayStamp(client.state.connection);
  return () => {
    const now = gatewayStamp(client.state.connection);
    if (stamp.gatewayId === null && now.target === stamp.target) {
      stamp = now;
      if (now.gatewayId === null) return;
    }
    heldTo(client, stamp);
  };
}

/** A name as the engine shows one: each control or format character as U+FFFD. */
const shown = (name: string) => name.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "\ufffd");

const taskFileOf = (file: TaskChangedFile): TaskFile => ({
  path: file.path,
  // Its folder is drawn from the engine's name for its path, never from the path.
  workspacePath: file.outside ? null : file.name,
  name: file.name.split("/").at(-1)!,
  kind: "modified",
  // One outside the bot's folder is never read, so it is never missing either.
  missing: !file.outside && !file.present,
  size: file.size,
  updatedAt: file.at,
  ...(file.worksOn !== undefined && { worksOn: file.worksOn }),
});

/** Room kept in an answer for what is not a file, as a gateway's list keeps it. */
const ANSWER_ROOM = 4_096;

/** The files that fit the viewer's channel, newest change first; the rest are counted. */
function fitting(files: TaskFile[], maxChars: number | undefined) {
  if (maxChars === undefined) return { kept: files, omitted: 0 };
  let used = ANSWER_ROOM;
  const kept: TaskFile[] = [];
  for (const file of files) {
    used += JSON.stringify(file).length + 1;
    if (used > maxChars) break;
    kept.push(file);
  }
  return { kept, omitted: files.length - kept.length };
}

const entryOf = (entry: FolderEntry): WorkspaceEntry => ({
  path: entry.path,
  name: entry.name,
  kind: entry.kind === "folder" ? "directory" : "file",
  size: entry.kind === "folder" ? null : entry.size,
  updatedAt: entry.changedAt,
});

/** A folder read no longer wanted before it went, so it was never sent. */
export class Dropped extends Error {
  constructor() {
    super("This read was no longer wanted, so it wasn't sent.");
  }
}

/** A bounded folder read whose turn didn't come in time, behind another folder read: never sent. */
export class Unsent extends Error {
  constructor() {
    super("Another folder read didn't finish in time, so this one wasn't sent.");
  }
}

/** A bounded folder read whose time ran out with no connection to send it on: never sent. */
export class NotSentOffline extends Error {
  constructor() {
    super("There was no connection to send this read on in time, so it wasn't sent.");
  }
}

/** A bounded folder read that was sent and not answered in time. */
export class Unanswered extends Error {
  constructor() {
    super("The engine didn't answer this read in time.");
  }
}

/** How long a bounded read waits for its turn, and then for its answer, each on its own. */
export type Bound = { clock: EngineClock; ms: number };

type Job = {
  kind: "bot.workspace" | "bot.workspace.search";
  payload: Record<string, unknown>;
  hold: () => void;
  bound: Bound | null;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  done: boolean;
  /** Ends its timer and its cancellation's listener. */
  stop: (() => void) | null;
};

/**
 * Each client's folder reads: the engine reads one folder at a time a connection (a page of a
 * folder, or a search of one, `bots/work.ts`), so one is under way and the rest wait their turn.
 * `stuck` is set once the one under way has outlived its bound: bounded reads then don't wait for
 * it, and it keeps its place until its answer, a refusal or the connection's end.
 */
type Queue = {
  busy: Job | null;
  waiting: Job[];
  stuck: boolean;
  /** Set while a bounded read at the front waits for a socket to take it. */
  watching: (() => void) | null;
};
const queues = new WeakMap<EngineClient, Queue>();

const settle = (job: Job, outcome: { value: unknown } | { error: unknown }) => {
  if (job.done) return;
  job.done = true;
  job.stop?.();
  job.stop = null;
  if ("error" in outcome) job.reject(outcome.error);
  else job.resolve(outcome.value);
};

/** Every bounded read still waiting: not sent, since the one under way is stuck. */
const settleWaiting = (queue: Queue) => {
  queue.waiting = queue.waiting.filter((job) => {
    if (job.bound === null) return true;
    settle(job, { error: new Unsent() });
    return false;
  });
};

/** A job that never went leaves the line, settled so; the read behind it takes the front. */
function leave(client: EngineClient, queue: Queue, job: Job, error: Error): void {
  queue.waiting = queue.waiting.filter((each) => each !== job);
  settle(job, { error });
  queue.watching?.();
  queue.watching = null;
  next(client, queue);
}

function next(client: EngineClient, queue: Queue): void {
  while (queue.busy === null && queue.waiting.length > 0) {
    const job = queue.waiting[0]!;
    if (job.done) {
      queue.waiting.shift();
      continue;
    }
    // A bounded read goes only when a socket takes it now, never kept to go at a later welcome
    // (a socket closing still reads as connected): it waits at the front, within its own time.
    if (job.bound !== null && !client.sendsNow()) {
      queue.watching ??= client.store.subscribe(() => {
        if (!client.sendsNow()) return;
        queue.watching?.();
        queue.watching = null;
        next(client, queue);
      });
      return;
    }
    queue.waiting.shift();
    try {
      job.hold();
    } catch (error) {
      settle(job, { error });
      continue;
    }
    const sent =
      job.bound === null
        ? client.read(job.kind, job.payload)
        : client.readNow(job.kind, job.payload);
    if (sent === null) {
      // Not taken after all: back to the front, to wait for a socket.
      queue.waiting.unshift(job);
      continue;
    }
    job.stop?.();
    job.stop = null;
    queue.busy = job;
    if (job.bound !== null) {
      // The socket took it: its answer has its own time, counted from now. Past it, the reads
      // waiting aren't sent.
      job.stop = job.bound.clock.after(job.bound.ms, () => {
        settle(job, { error: new Unanswered() });
        queue.stuck = true;
        settleWaiting(queue);
      });
    }
    void sent
      .then(
        (value) => settle(job, { value }),
        (error: unknown) => settle(job, { error }),
      )
      .finally(() => {
        // Answered, refused or cut off with its connection: its place is free.
        queue.busy = null;
        queue.stuck = false;
        next(client, queue);
      });
  }
}

/**
 * `kind` read once the folder read before it on this client is done. A read that waited its turn
 * goes only to `hold`'s connection, and so does what it answers. A read `signal` cancels before it
 * went leaves the line at once and rejects with `Dropped`; one already sent is never taken back.
 * With a `bound`, a read goes only when a socket takes it then, and once: it waits that long to go
 * (else `Unsent` behind another folder read, or `NotSentOffline` with no connection), then from the
 * send that long for its answer (else `Unanswered`); a stuck read ahead of it settles it at once.
 * Its connection ending before the answer cuts it off (`ReadCutOff`): it is never sent again.
 */
export async function folderRead(
  client: EngineClient,
  hold: () => void,
  kind: "bot.workspace" | "bot.workspace.search",
  payload: Record<string, unknown>,
  { signal, bound = null }: { signal?: AbortSignal; bound?: Bound | null } = {},
): Promise<unknown> {
  let queue = queues.get(client);
  if (queue === undefined) {
    queue = { busy: null, waiting: [], stuck: false, watching: null };
    queues.set(client, queue);
  }
  const line = queue;
  const answer = await new Promise<unknown>((resolve, reject) => {
    const job: Job = { kind, payload, hold, bound, resolve, reject, done: false, stop: null };
    if (signal?.aborted) return settle(job, { error: new Dropped() });
    if (bound !== null && line.stuck) return settle(job, { error: new Unsent() });
    const stops: (() => void)[] = [];
    if (signal !== undefined) {
      const cancel = () => {
        if (!job.done && line.busy !== job) leave(client, line, job, new Dropped());
      };
      signal.addEventListener("abort", cancel);
      stops.push(() => signal.removeEventListener("abort", cancel));
    }
    if (bound !== null) {
      const wait = bound.clock.after(bound.ms, () => {
        if (line.busy === job) return;
        leave(client, line, job, client.sendsNow() ? new Unsent() : new NotSentOffline());
      });
      stops.push(wait);
    }
    // Both end when it goes or settles: once it went, it is never taken back, and its answer has
    // a time of its own.
    job.stop = () => stops.forEach((stop) => stop());
    line.waiting.push(job);
    next(client, line);
  });
  hold();
  return answer;
}

/** The viewer's marks, on its connection now: another connection's are forgotten. */
function marksOf(viewer: Viewer): Map<string, string> {
  const stamp = gatewayStamp(viewer.client.state.connection);
  if (!sameStamp(viewer.pages.stamp, stamp)) viewer.pages = { stamp, marks: new Map() };
  return viewer.pages.marks;
}

/** A page of the task's changed files, newest change first, held to `hold`'s connection. */
async function taskFilesPage(
  client: EngineClient,
  hold: () => void,
  taskId: string,
  after: number | null,
) {
  const page = (await client.read("task.files", { taskId, after })) as {
    files: TaskChangedFile[];
    unchecked?: number;
    next: number | null;
    complete: boolean;
  };
  hold();
  return page;
}

/** A page of one folder of the bot's folder, in its turn (`folderRead`). */
const folderPage = async (
  client: EngineClient,
  hold: () => void,
  botId: string,
  path: string,
  after: string | null,
) =>
  (await folderRead(client, hold, "bot.workspace", { botId, path, after })) as {
    entries: FolderEntry[];
    next: string | null;
  };

const pageKey = (botId: string, path: string, offset: number) =>
  JSON.stringify([botId, path, offset]);

const PICTURES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** What the reader draws of a file, by the engine's type; a file of no type is text if it reads as text. */
function kindOf(type: string, bytes: Uint8Array): { kind: FileKind; mimeType: string } | null {
  if (PICTURES.has(type)) return { kind: "image", mimeType: type };
  if (type === "text/plain") return { kind: "text", mimeType: type };
  if (type !== "application/octet-stream" || bytes.includes(0) || utf8Strict(bytes) === null) {
    return null;
  }
  return { kind: "text", mimeType: "text/plain" };
}

/** An older engine gives only the size and modification time for each piece. */
function sameWrite(first: FolderFilePiece, piece: FolderFilePiece): boolean {
  return (
    first.size === piece.size &&
    first.changedAt === piece.changedAt &&
    first.version === piece.version
  );
}

const NOT_READ = "The file's content could not be read.";

/** A whole file by its exact path, a piece at a time, as the reader takes it. */
async function readFile(
  viewer: Viewer,
  kind: "task.files.file" | "bot.workspace.file",
  asked: Record<string, string>,
): Promise<FileRead> {
  const { client, transfers, policy } = viewer;
  const hold = holdHere(client);
  const parts: Uint8Array[] = [];
  let facts: FileFacts | undefined;
  let first: FolderFilePiece | undefined;
  for (let at = 0; ;) {
    let piece: FolderFilePiece;
    try {
      piece = (await client.read(kind, { ...asked, offset: at })) as FolderFilePiece;
    } catch (error) {
      if (
        error instanceof EngineRefusal &&
        (error.reason === FILE_NOT_ALLOWED ||
          error.reason === FILE_GONE ||
          error.reason === CHANGED_WHILE_READ ||
          error.reason === FILE_UNREADABLE)
      ) {
        return {
          status: "failed",
          message: error.reason,
          retryable: error.reason === FILE_UNREADABLE || error.reason === CHANGED_WHILE_READ,
        };
      }
      throw error;
    }
    hold();
    // Pieces of a file that changed between reads would join into a file that never was.
    first ??= piece;
    if (!sameWrite(first, piece)) return { status: "failed", message: CHANGED_WHILE_READ };
    facts = {
      name: shown(piece.name),
      path: asked.path!,
      size: piece.size,
      updatedAt: piece.changedAt,
      mimeType: piece.type,
    };
    if (piece.bytes === null || piece.size > MAX_TRANSFER_BYTES) {
      const limit = {
        code: "text-too-large",
        size: piece.size,
        limit: MAX_TRANSFER_BYTES,
        ...(piece.bytes !== null && { savable: true as const }),
      } as const;
      return { status: "cannot-show", facts, limit };
    }
    const bytes = fromBase64(piece.bytes);
    if (bytes === null || piece.offset !== at) return { status: "failed", message: NOT_READ };
    parts.push(bytes);
    at += bytes.length;
    if (piece.done || bytes.length === 0) {
      if (at !== piece.size) return { status: "failed", message: NOT_READ };
      break;
    }
  }
  const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    data.set(part, at);
    at += part.length;
  }
  const drawn = kindOf(facts.mimeType!, data);
  if (drawn === null) {
    return {
      status: "cannot-show",
      facts,
      limit: { code: "not-text-or-media", mimeType: null },
      file: { bytes: data.length, transfer: transfers.start(viewer, data, policy.maxResultChars) },
    };
  }
  return {
    status: "content",
    facts: { ...facts, mimeType: drawn.mimeType },
    reader: kind === "task.files.file" ? "sessions.files.get" : "agents.workspace.get",
    ...drawn,
    bytes: data.length,
    hash: sha256Hex(data),
    transfer: transfers.start(viewer, data, policy.maxResultChars),
  };
}

/**
 * A file of a bot's folder for a save, as it is there now: its name, its size and its bytes a piece
 * at a time, past what the reader shows and up to what the engine reads. Every read is held to the
 * engine `stamp` names. A file that changes before its last piece ends the save, so what is saved
 * is one version of it.
 */
export async function workFileForSave(
  client: EngineClient,
  stamp: GatewayStamp,
  file: WorkFilePlace,
): Promise<{ name: string; size: number; pieces(): AsyncGenerator<Uint8Array> }> {
  const read = async (offset: number, length?: number) => {
    heldTo(client, stamp);
    const at = { path: file.path, offset, ...(length !== undefined && { length }) };
    const piece = (await (file.kind === "task"
      ? client.read("task.files.file", { taskId: file.key, ...at })
      : client.read("bot.workspace.file", { botId: file.botId, ...at }))) as FolderFilePiece;
    heldTo(client, stamp);
    return piece;
  };
  const facts = await read(0, 1);
  const name = shown(facts.name);
  if (facts.bytes === null) throw new Error(fileTooLarge(name));
  return {
    name,
    size: facts.size,
    async *pieces() {
      for (let at = 0; ;) {
        const piece = await read(at);
        if (!sameWrite(facts, piece)) throw new Error(CHANGED_WHILE_READ);
        const bytes = piece.bytes === null ? null : fromBase64(piece.bytes);
        if (bytes === null || piece.offset !== at) throw new Error(NOT_READ);
        if (bytes.length > 0) yield bytes;
        at += bytes.length;
        if (piece.done || bytes.length === 0) {
          if (at !== facts.size) throw new Error(NOT_READ);
          return;
        }
      }
    },
  };
}

export const WORK_FILE_COMMANDS = {
  /** Every file the task's list holds, a page at a time to its end. */
  async listTaskFiles(command, { client, mine, policy }) {
    const key = mine(command.key);
    const hold = holdHere(client);
    const files: TaskFile[] = [];
    let complete = true;
    let unchecked = 0;
    for (let after: number | null = null; ;) {
      const page = await taskFilesPage(client, hold, key, after);
      files.push(...page.files.map(taskFileOf));
      complete &&= page.complete;
      unchecked += page.unchecked ?? 0;
      if (page.next === null) break;
      after = page.next;
    }
    const { kept, omitted } = fitting(files, policy.maxResultChars);
    return {
      key,
      root: null,
      // A task's files are in its bot's own folder.
      folder: { kind: "workspace", sameAsWorkspace: true },
      gitCheckout: null,
      files: kept,
      omitted,
      ...(complete ? {} : { incomplete: true as const }),
      ...(unchecked > 0 && { unchecked }),
      checkedAt: Date.now(),
    };
  },
  async readTaskFile(command, viewer) {
    const taskId = viewer.mine(command.key);
    return readFile(viewer, "task.files.file", { taskId, path: command.path });
  },
  /**
   * A page of a folder by its number: the first from the folder's start, any other from the mark
   * the page before it gave this viewer on this connection. One asked by a number with no mark was
   * drawn on an earlier connection, or by another viewer, and is never read here.
   */
  async listWorkspace(command, viewer) {
    const { client } = viewer;
    const { botId, path, offset } = command;
    const marks = marksOf(viewer);
    const after = offset === 0 ? null : marks.get(pageKey(botId, path, offset));
    if (after === undefined) throw new Error(CHANGED_WHILE_CHOOSING);
    const hold = holdHere(client);
    // The engine's own entries (`bot.json`, `CLAUDE.md`, its skill links) are not a person's to
    // see; a page of only those is passed over, so each page moves on.
    let page = await folderPage(client, hold, botId, path, after);
    while (page.next !== null && page.entries.every((entry) => entry.engine)) {
      page = await folderPage(client, hold, botId, path, page.next);
    }
    const entries = page.entries.filter((entry) => !entry.engine).map(entryOf);
    const nextOffset = offset + entries.length;
    if (page.next !== null) marks.set(pageKey(botId, path, nextOffset), page.next);
    return {
      botId,
      path,
      entries,
      // Its whole count is known once its last page is read; until then, that there are more.
      totalEntries: page.next === null ? nextOffset : nextOffset + 1,
      offset,
      nextOffset,
      checkedAt: Date.now(),
      missing: false,
    };
  },
  async readWorkspaceFile(command, viewer) {
    return readFile(viewer, "bot.workspace.file", { botId: command.botId, path: command.path });
  },
} satisfies Handlers;

/** The most pages one "@" answer reads of the task's changed files, and of the bot's folder without a search. */
export const MENTION_READS = 10;

/**
 * A path "@" may put in a message as it is: relative to the bot's folder, shown exactly as it reads
 * (no control or format character), and short enough for a row to insert.
 */
const insertable = (path: string) =>
  path !== "" &&
  !path.startsWith("/") &&
  !path.split("/").includes("..") &&
  shown(path) === path &&
  path.length < MAX_INSERT_CHARS;

/**
 * The files "@" offers in a task, at most `room`: first the task's changed files inside the bot's
 * folder that are there now, newest change first, in at most `MENTION_READS` reads, then the files
 * of the bot's folder: with something typed, as the engine's search finds them, however many
 * folders there are; with nothing typed, or no answer from the search, a folder at a time from the
 * top, in at most `MENTION_READS` reads more. None in a folder whose name starts with ".". Each
 * whose name holds `query`. A row shows the file's name, with the folder it is in as its detail, and
 * inserts its path in the bot's folder. `partial` when some of the folder wasn't read.
 */
export async function fileMentionRows(
  client: EngineClient,
  taskId: string,
  botId: string,
  query: string,
  room: number,
): Promise<{ rows: MenuRow[]; partial: boolean }> {
  const hold = holdHere(client);
  const folded = (text: string) => typedMarks(text).normalize("NFC").toLowerCase();
  const needle = folded(query);
  const rows: MenuRow[] = [];
  const offered = new Set<string>();
  const offer = (path: string) => {
    if (rows.length >= room || offered.has(path) || !insertable(path)) return;
    const at = path.lastIndexOf("/");
    const name = path.slice(at + 1);
    if (!folded(name).includes(needle)) return;
    offered.add(path);
    rows.push({ kind: "file", name, description: at < 0 ? null : path.slice(0, at), insert: path });
  };
  const search = async () =>
    (await folderRead(client, hold, "bot.workspace.search", { botId, query, mention: true })) as {
      hits: { path: string }[];
      complete: boolean;
    };
  let partial = false;
  // A read that failed, however it failed, leaves the rows found. Only a connection that changed
  // under the reads (`hold`) refuses the whole answer.
  try {
    for (let after: number | null = null, read = 0; read < MENTION_READS && rows.length < room;) {
      read += 1;
      const page = await taskFilesPage(client, hold, taskId, after);
      for (const file of page.files) if (!file.outside && file.present) offer(file.path);
      if (page.next === null) break;
      after = page.next;
    }
    const found = query === "" ? null : await search().catch(hold);
    if (found) {
      // An engine from before `mention` gives files in such folders too.
      for (const { path } of found.hits) if (!/(?:^|\/)\.[^/]*\//.test(path)) offer(path);
      partial = !found.complete;
    } else {
      const unread: { path: string; after: string | null }[] = [{ path: "", after: null }];
      for (
        let read = 0;
        unread.length > 0 && read < MENTION_READS && rows.length < room;
        read += 1
      ) {
        const { path, after } = unread.shift()!;
        const page = await folderPage(client, hold, botId, path, after);
        if (page.next !== null) unread.unshift({ path, after: page.next });
        for (const entry of page.entries) {
          if (entry.engine) continue;
          if (entry.kind === "file") offer(entry.path);
          else if (entry.kind === "folder" && !entry.name.startsWith("."))
            unread.push({ path: entry.path, after: null });
        }
      }
      partial = unread.length > 0;
    }
  } catch {
    hold();
    partial = true;
  }
  return { rows, partial: partial || rows.length >= room };
}
