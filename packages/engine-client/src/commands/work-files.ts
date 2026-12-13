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
  utf8Strict,
  type FileFacts,
  type FileKind,
  type FileRead,
  type MenuRow,
  type TaskFile,
  type WorkspaceEntry,
} from "@clawtrate/core";
import type { FolderEntry, FolderFilePiece, TaskChangedFile } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import type { EngineClock } from "../clock.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";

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

/** A folder read that was no longer wanted by its turn, so it was never sent. */
export class Dropped extends Error {
  constructor() {
    super("This read was no longer wanted, so it wasn't sent.");
  }
}

/** A bounded folder read whose turn didn't come in time: it was never sent. */
export class Unsent extends Error {
  constructor() {
    super("Another folder read didn't finish in time, so this one wasn't sent.");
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
  wanted: () => boolean;
  bound: Bound | null;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  done: boolean;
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
  /** Set while a bounded read at the front waits for a connection to go to. */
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

function next(client: EngineClient, queue: Queue): void {
  while (queue.busy === null && queue.waiting.length > 0) {
    const job = queue.waiting.shift()!;
    if (job.done) continue;
    if (!job.wanted()) {
      settle(job, { error: new Dropped() });
      continue;
    }
    // A bounded read goes only to a connection there now, never kept to go at a later welcome:
    // it waits at the front, within its own time, until one is there.
    if (job.bound !== null && client.state.connection.status !== "connected") {
      queue.waiting.unshift(job);
      queue.watching ??= client.store.subscribe((state) => {
        if (state.connection.status !== "connected") return;
        queue.watching?.();
        queue.watching = null;
        next(client, queue);
      });
      return;
    }
    try {
      job.hold();
    } catch (error) {
      settle(job, { error });
      continue;
    }
    job.stop?.();
    job.stop = null;
    queue.busy = job;
    const sent = client.read(job.kind, job.payload);
    if (job.bound !== null) {
      // Its answer has its own time, counted from now: past it, the reads waiting aren't sent.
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
        queue.busy = null;
        queue.stuck = false;
        next(client, queue);
      });
  }
}

/**
 * `kind` read once the folder read before it on this client is done. A read that waited its turn
 * goes only to `hold`'s connection, and so does what it answers. When its turn comes, a read that
 * `wanted` says is no longer wanted is not sent, and rejects with `Dropped`; one already sent is
 * never taken back. With a `bound`, a read waits that long for its turn (else `Unsent`) and, once
 * sent, that long for its answer (else `Unanswered`); a stuck read ahead of it settles it at once.
 */
export async function folderRead(
  client: EngineClient,
  hold: () => void,
  kind: "bot.workspace" | "bot.workspace.search",
  payload: Record<string, unknown>,
  { wanted = () => true, bound = null }: { wanted?: () => boolean; bound?: Bound | null } = {},
): Promise<unknown> {
  let queue = queues.get(client);
  if (queue === undefined) {
    queue = { busy: null, waiting: [], stuck: false, watching: null };
    queues.set(client, queue);
  }
  const line = queue;
  const answer = await new Promise<unknown>((resolve, reject) => {
    const job: Job = {
      kind,
      payload,
      hold,
      wanted,
      bound,
      resolve,
      reject,
      done: false,
      stop: null,
    };
    if (bound !== null && line.stuck) return settle(job, { error: new Unsent() });
    if (bound !== null)
      job.stop = bound.clock.after(bound.ms, () => {
        if (line.busy === job) return;
        line.waiting = line.waiting.filter((each) => each !== job);
        settle(job, { error: new Unsent() });
        // The front may have been this one, waiting for a connection: the rest go on.
        if (line.waiting.length === 0) {
          line.watching?.();
          line.watching = null;
        } else if (line.watching === null) next(client, line);
      });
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
  for (let at = 0; ;) {
    const piece = (await client.read(kind, { ...asked, offset: at })) as FolderFilePiece;
    hold();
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
      } as const;
      return { status: "cannot-show", facts, limit };
    }
    const bytes = fromBase64(piece.bytes);
    if (bytes === null)
      return { status: "failed", message: "The file's content could not be read." };
    parts.push(bytes);
    at += bytes.length;
    if (piece.done || bytes.length === 0) break;
  }
  const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    data.set(part, at);
    at += part.length;
  }
  const drawn = kindOf(facts.mimeType!, data);
  if (drawn === null) {
    return { status: "cannot-show", facts, limit: { code: "not-text-or-media", mimeType: null } };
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

export const WORK_FILE_COMMANDS = {
  /** Every file the task's list holds, a page at a time to its end. */
  async listTaskFiles(command, { client, mine, policy }) {
    const key = mine(command.key);
    const hold = holdHere(client);
    const files: TaskFile[] = [];
    let complete = true;
    for (let after: number | null = null; ;) {
      const page = await taskFilesPage(client, hold, key, after);
      files.push(...page.files.map(taskFileOf));
      complete &&= page.complete;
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

/** The most pages one "@" answer reads of each list: the task's changed files, and the bot's folder. */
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
 * of the bot's folder, a folder at a time from the top, in at most `MENTION_READS` reads more
 * (folders whose name starts with "." are not opened). Each whose name holds `query`. A row shows the file's name, with the folder it
 * is in as its detail, and inserts its path in the bot's folder.
 */
export async function fileMentionRows(
  client: EngineClient,
  taskId: string,
  botId: string,
  query: string,
  room: number,
): Promise<MenuRow[]> {
  const hold = holdHere(client);
  const needle = query.toLowerCase();
  const rows: MenuRow[] = [];
  const offered = new Set<string>();
  const offer = (path: string) => {
    if (rows.length >= room || offered.has(path) || !insertable(path)) return;
    const at = path.lastIndexOf("/");
    const name = path.slice(at + 1);
    if (!name.toLowerCase().includes(needle)) return;
    offered.add(path);
    rows.push({ kind: "file", name, description: at < 0 ? null : path.slice(0, at), insert: path });
  };
  for (let after: number | null = null, read = 0; read < MENTION_READS && rows.length < room;) {
    read += 1;
    const page = await taskFilesPage(client, hold, taskId, after);
    for (const file of page.files) if (!file.outside && file.present) offer(file.path);
    if (page.next === null) break;
    after = page.next;
  }
  const folders = [""];
  let reads = 0;
  while (folders.length > 0 && reads < MENTION_READS && rows.length < room) {
    const path = folders.shift()!;
    for (let after: string | null = null; reads < MENTION_READS && rows.length < room;) {
      reads += 1;
      const page = await folderPage(client, hold, botId, path, after);
      for (const entry of page.entries) {
        if (entry.engine) continue;
        if (entry.kind === "file") offer(entry.path);
        else if (entry.kind === "folder" && !entry.name.startsWith(".")) folders.push(entry.path);
      }
      if (page.next === null) break;
      after = page.next;
    }
  }
  return rows;
}
