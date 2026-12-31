// The files a bot handed over in a task (`send_file`), read as a gateway's are: a picture to draw,
// a file to open or save, and the task's list of them for "Sent in chat". So are the files of a
// message between bots, from either bot's task. Each is read with `task.file` only while the engine
// the screen drew it from is still the connected one. Nothing a file holds is logged.
import {
  chatDocument,
  cleanFileName,
  fromBase64,
  type GatewayStamp,
  isReducedPictureSize,
  MAX_CHAT_FILE_BYTES,
  MAX_HANDED_FILES,
  MAX_HISTORY_ITEMS,
  ownPictureRead,
  type ChatFileRead,
  type ChatPictureRead,
  type HandedFileEntry,
  type HandedFileList,
  quoteTitle,
} from "@clawtrate/core";
import { FILE_GONE, type HandedFile, type Message } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { mailCopiesKept } from "../fold/cards.ts";
import { onlyNewest, type EarlierPage } from "../fold/record.ts";
import { isHandedPicture, ownDocument } from "../fold/transcript.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { exchangedFile, MAX_SHOWN_FILES, type ShownFile } from "./exchange.ts";
import { picturePiece, readWhole, taskFileFrom } from "./files.ts";

const PICTURE_FAILED = "The picture didn't load.";
const FILE_FAILED = "The file didn't load.";
const LIST_FAILED = "The files didn't load.";
const VIEWER_GONE = "this viewer has disconnected";

const NO_MESSAGES: readonly Message[] = [];

/**
 * A file the task's conversation shows from a bot, in what this client holds of it: one its bot
 * handed over, one that came with another bot's message, or one its bot sent another bot, which is
 * a file of the task that message started. Else one of an exchange read here (`exchangedFile`).
 * A person's own documents open here too, once sent.
 */
function shownFile(
  client: EngineClient,
  taskId: string,
  id: string,
): (ShownFile & { incoming?: true; mail?: true; gone?: true }) | undefined {
  const record = client.record(taskId);
  // The engine's copy of a file that goes with an email, read as its card shows it: once the card
  // keeps none, it is gone.
  for (const request of record?.requests ?? []) {
    const file = request.action?.mail?.files?.find((each) => each.id === id);
    if (file === undefined) continue;
    const { name, type, size } = file;
    return {
      id,
      name,
      type,
      size,
      taskId,
      mail: true,
      ...(!mailCopiesKept(request) && { gone: true }),
    };
  }
  for (const message of record?.messages ?? NO_MESSAGES) {
    if (message.role !== "person" && message.role !== "bot") continue;
    const files = message.role === "bot" ? [message.file] : message.files;
    const file = files.find((each) => each?.id === id);
    if (!file) continue;
    if (
      message.role === "person" &&
      !message.fromBot &&
      (!ownDocument(message, file) ||
        record?.turns.some((turn) => turn.messageId === message.id && turn.status === "queued"))
    )
      continue;
    const { name, type, size } = file;
    return { id, name, type, size, taskId, ...(message.role !== "bot" && { incoming: true }) };
  }
  for (const { startedTaskId, askedFiles } of record?.items ?? []) {
    const file = askedFiles?.find((each) => each.id === id);
    if (startedTaskId === undefined || file?.type === undefined || file.size === undefined)
      continue;
    return { id, name: file.name, type: file.type, size: file.size, taskId: startedTaskId };
  }
  return exchangedFile(client, taskId, id);
}

/**
 * The task a viewer reads the file in: one it has open, or the other bot's that an exchange read
 * here gave the file of, which needn't be open.
 */
const shownIn = (viewer: Viewer, key: string, id: string) =>
  exchangedFile(viewer.client, key, id)?.taskId === key ? key : viewer.mine(key);

/**
 * Only incoming files this client opened successfully, or found too large to show (#6565). Keep
 * their metadata, never their bytes.
 * The oldest read goes first. The engine decides every read again, including Save.
 */
const readHere = new WeakMap<EngineClient, Map<string, ShownFile>>();
const readKey = ({ gatewayId, target }: GatewayStamp, taskId: string, id: string) =>
  `${gatewayId}\n${target}\n${taskId}\n${id}`;

function keepRead(client: EngineClient, stamp: GatewayStamp, taskId: string, file: ShownFile) {
  const held = readHere.get(client) ?? new Map<string, ShownFile>();
  readHere.set(client, held);
  const key = readKey(stamp, taskId, file.id);
  held.delete(key);
  held.set(key, file);
  if (held.size > MAX_SHOWN_FILES) held.delete(held.keys().next().value!);
}

/**
 * `shownFile`, else one read here before whose message is older than those the task holds now, as
 * when the task was left and opened again: `task.handed` never names one from another bot (#6465).
 * With every message held, one that none of them shows is not in the conversation.
 */
function shownOrRead(
  client: EngineClient,
  stamp: GatewayStamp,
  taskId: string,
  id: string,
): ReturnType<typeof shownFile> {
  const shown = shownFile(client, taskId, id);
  const record = client.record(taskId);
  if (shown !== undefined || (record?.earlier !== true && !record?.gap)) return shown;
  return readHere.get(client)?.get(readKey(stamp, taskId, id));
}

/**
 * `shownOrRead` once this client holds the task: one opened again shows no file until its snapshot
 * is here, and only that says a file came with another bot's message (#6465). The wait throws, with
 * nothing read, once the viewer has left the task or gone, or `stamp`'s engine isn't the connected
 * one.
 */
async function shownOnceHeld(viewer: Viewer, stamp: GatewayStamp, key: string, id: string) {
  const { client, signal } = viewer;
  const shown = shownOrRead(client, stamp, key, id);
  if (shown !== undefined || client.record(key) !== undefined) return shown;
  await new Promise<void>((resolve, reject) => {
    const end = (settle: () => void) => {
      stop();
      signal.removeEventListener("abort", check);
      settle();
    };
    const check = () => {
      try {
        if (signal.aborted) throw new Error(VIEWER_GONE);
        heldTo(client, stamp);
        viewer.mine(key);
      } catch (error) {
        return end(() => reject(error));
      }
      if (client.record(key) !== undefined) end(resolve);
    };
    const stop = client.store.subscribe(check);
    signal.addEventListener("abort", check);
  });
  return shownOrRead(client, stamp, key, id);
}

// A file listed before its message was loaded can be opened or saved without walking the
// whole history again. Only the metadata is kept. The engine decides each read of its bytes.
const listed = new WeakMap<EngineClient, Map<string, HandedFile>>();
function keep(client: EngineClient, stamp: GatewayStamp, key: string, files: HandedFile[]) {
  const held = listed.get(client) ?? new Map<string, HandedFile>();
  for (const file of files) held.set(readKey(stamp, key, file.id), file);
  listed.set(client, held);
}

/** At most this many pages of `task.handed` are read for one list: 10,000 files. */
const MAX_HANDED_PAGES = 50;

/**
 * The files the task's bot handed over, newest first, paged from the engine (`task.handed`): those
 * of messages older than the ones this client holds too. With `before`, only those of messages
 * before that place in the task. `whole`: the last page was read.
 */
async function handedPages(
  client: EngineClient,
  key: string,
  before: number | null = null,
): Promise<{ files: HandedFile[]; whole: boolean }> {
  const files: HandedFile[] = [];
  let after = before;
  for (let page = 0; page < MAX_HANDED_PAGES; page += 1) {
    const read = (await client.read("task.handed", {
      taskId: key,
      ...(after === null ? {} : { after }),
    })) as { files: HandedFile[]; next: number | null };
    files.push(...read.files);
    if (read.next === null) return { files, whole: true };
    after = read.next;
  }
  return { files, whole: false };
}

// task.handed lists only bot files. A citation that names none of them may name a document you
// sent. Read without steps, leaving the chat's scroll position alone.
async function namedDocuments(
  client: EngineClient,
  key: string,
  stamp: GatewayStamp,
  title: string,
  until: number,
) {
  const record = client.record(key);
  if (!record || record.skipped?.some((gap) => gap.tooLarge)) throw new Error(LIST_FAILED);
  const found = new Map<string, HandedFile>();
  // The oldest visible page can be above a gap. Start from the newest
  // contiguous part so files between the two parts are checked too.
  let page: EarlierPage = onlyNewest(record);
  for (let n = 0; ; n++) {
    for (const message of page.messages) {
      if (message.role !== "person" || !message.files.length || message.ordinal >= until) continue;
      if (page.turns.some((turn) => turn.messageId === message.id && turn.status === "queued"))
        continue;
      for (const file of message.files) {
        if (ownDocument(message, file) && quoteTitle(file.name) === title)
          found.set(file.id, { ...file, ordinal: message.ordinal, at: message.createdAt });
      }
    }
    if (!page.earlier) return found;
    const before =
      page.messages.find((message) => !page.apart?.includes(message.id))?.id ?? page.oldest;
    if (!before || n >= MAX_HANDED_PAGES) throw new Error(LIST_FAILED);
    heldTo(client, stamp);
    page = (await client.read("task.history", {
      taskId: key,
      before,
      limit: MAX_HISTORY_ITEMS,
      steps: false,
    })) as EarlierPage;
  }
}

/** Every file handed over by the bot, kept as last read. */
async function allHanded(
  client: EngineClient,
  stamp: GatewayStamp,
  key: string,
): Promise<HandedFile[]> {
  const { files: all } = await handedPages(client, key);
  keep(client, stamp, key, all);
  return all;
}

/** Save can also ask for the original of a picture the person gave. */
const givenFile = (client: EngineClient, taskId: string, id: string) =>
  client
    .record(taskId)
    ?.messages.filter((message) => message.role === "person" && !message.fromBot)
    .flatMap((message) => message.files)
    .find((file) => file.id === id);

/**
 * A file the task's conversation shows, a bot's or one a person gave, for the host to save: its name
 * as the conversation shows it, its size as the engine gave it, and its bytes from the first, a
 * `task.file` read at a time.
 * The task must be one this client follows, or one an exchange read here gave the file of, and every
 * read is held to the engine `stamp` names: once another engine or none is connected, the next read
 * throws, as do a refused read, a piece that isn't where the last one ended and one that isn't
 * base64. Counting the bytes against the size is the caller's.
 */
export function handedForSave(
  client: EngineClient,
  stamp: GatewayStamp,
  taskId: string,
  fileId: string,
): { name: string; size: number; pieces(): AsyncGenerator<Uint8Array> } {
  heldTo(client, stamp);
  // One of the messages held or read before, else one listed from the task's older messages.
  const shown = shownOrRead(client, stamp, taskId, fileId);
  const file =
    shown ??
    listed.get(client)?.get(readKey(stamp, taskId, fileId)) ??
    givenFile(client, taskId, fileId);
  if (file === undefined) throw new Error(FILE_FAILED);
  if (shown?.gone) throw new Error(FILE_GONE);
  const from = shown?.taskId ?? taskId;
  return {
    name: cleanFileName(file.name),
    size: file.size,
    async *pieces() {
      for (let at = 0; ;) {
        heldTo(client, stamp);
        const read = (await client.read("task.file", { taskId: from, fileId, offset: at })) as {
          offset: number;
          bytes: string;
          done: boolean;
        };
        const bytes = fromBase64(read.bytes);
        if (bytes === null || read.offset !== at) throw new Error(FILE_FAILED);
        if (bytes.length > 0) yield bytes;
        at += bytes.length;
        if (read.done || bytes.length === 0) return;
      }
    },
  };
}

/** "Sent in chat" of a task's messages: the same list for the same messages. */
const lists = new WeakMap<readonly Message[], HandedFileList>();

const entryOf = (file: HandedFile): HandedFileEntry => {
  const document = chatDocument(file.document);
  return {
    artifactId: file.id,
    name: cleanFileName(file.name),
    mimeType: file.type,
    sizeBytes: file.size,
    seq: file.ordinal,
    at: file.at,
    ...(document && { document }),
  };
};

export const HANDED_COMMANDS = {
  /** A picture from a bot, drawn only from bytes of a type drawn. */
  async readChatPicture(command, viewer): Promise<ChatPictureRead> {
    // Only a picture drawn from this engine is read from it: one with no stamp is never read.
    if (command.stamp === undefined) return { status: "failed", message: PICTURE_FAILED };
    heldTo(viewer.client, command.stamp);
    const key = shownIn(viewer, command.key, command.artifactId);
    const file = shownFile(viewer.client, key, command.artifactId);
    if (file === undefined || file.gone || !isHandedPicture(file)) {
      return { status: "failed", message: PICTURE_FAILED };
    }
    if (isReducedPictureSize(file.size)) {
      const picture = {
        mimeType: file.type,
        size: file.size,
        offset: command.offset ?? 0,
        maxChars: viewer.policy.maxResultChars,
      };
      const piece = await picturePiece(picture, taskFileFrom(viewer.client, file.taskId, file.id));
      return typeof piece === "object" && piece !== null
        ? piece
        : { status: "failed", message: PICTURE_FAILED };
    }
    const bytes = await readWhole(viewer.client, file.taskId, file.id, file.size);
    if (bytes === null) return { status: "failed", message: PICTURE_FAILED };
    const read = ownPictureRead({ mimeType: file.type, content: bytes }, (whole) =>
      viewer.transfers.start(viewer, whole, viewer.policy.maxResultChars),
    );
    return read.status === "content" || read.status === "failed"
      ? read
      : { status: "failed", message: PICTURE_FAILED };
  },
  /** A file in the chat, its bytes as the engine serves them, up to what a viewer takes. */
  async readChatFile(command, viewer): Promise<ChatFileRead> {
    heldTo(viewer.client, command.stamp);
    const key = shownIn(viewer, command.key, command.artifactId);
    // The task's whole list can recover older files handed over by its own bot.
    const shown = await shownOnceHeld(viewer, command.stamp, key, command.artifactId);
    const file =
      shown ??
      listed.get(viewer.client)?.get(readKey(command.stamp, key, command.artifactId)) ??
      (await allHanded(viewer.client, command.stamp, key)).find(
        (each) => each.id === command.artifactId,
      );
    if (file === undefined) return { status: "failed", message: FILE_FAILED };
    // An email's file the engine no longer keeps, as its card ended without the email going.
    const gone = { status: "failed", message: FILE_GONE, gone: true } as const;
    if (shown?.gone) return gone;
    if (file.size > MAX_CHAT_FILE_BYTES) {
      if (shown?.incoming) keepRead(viewer.client, command.stamp, key, shown);
      return { status: "too-large", limit: MAX_CHAT_FILE_BYTES };
    }
    let bytes: Uint8Array | null;
    try {
      bytes = await readWhole(viewer.client, shown?.taskId ?? key, file.id, file.size);
    } catch (error) {
      // Its bytes are no longer kept: it says so, and a second try would find nothing (#3864). An
      // email's that the card ended since it was drawn is not in the task any more.
      if (error instanceof EngineRefusal && (error.reason === FILE_GONE || shown?.mail))
        return gone;
      throw error;
    }
    if (bytes === null) return { status: "failed", message: FILE_FAILED };
    if (shown?.incoming) keepRead(viewer.client, command.stamp, key, shown);
    const { transfers, policy } = viewer;
    return {
      status: "content",
      mimeType: file.type.toLowerCase(),
      bytes: bytes.length,
      transfer: transfers.start(viewer, bytes, policy.maxResultChars),
    };
  },
  /** Every file the task's bot handed over, newest first; or those `named` asks for. */
  async listHandedFiles(command, viewer): Promise<HandedFileList> {
    heldTo(viewer.client, command.stamp);
    const key = viewer.mine(command.key);
    // A list is kept by its task's messages: with no record yet there are none, so it isn't kept.
    const messages = viewer.client.record(key)?.messages;
    if (command.named !== undefined) {
      const { title, before, until } = command.named;
      const placeOf = (id?: string) => messages?.find((message) => message.id === id)?.ordinal;
      const asked = placeOf(before);
      if (asked === undefined) throw new Error(LIST_FAILED);
      // With `until` no message held here, the files before `before` are all there is to say.
      const end = Math.max(asked, placeOf(until) ?? asked);
      const read = await handedPages(viewer.client, key, end);
      if (!read.whole) throw new Error(LIST_FAILED);
      const askedAbout = (file: HandedFile) => file.ordinal < asked;
      let found = read.files.filter((file) => quoteTitle(entryOf(file).name) === title);
      // shortcut: beside a bot's file, your own of that name counts only where it is loaded. The
      // whole chat is read for it only without one. Ask the engine once it lists both.
      const own = found.some(askedAbout)
        ? new Map<string, HandedFile>()
        : await namedDocuments(viewer.client, key, command.stamp, title, end);
      heldTo(viewer.client, command.stamp);
      found = [...found, ...own.values()].sort((a, b) => b.ordinal - a.ordinal);
      // One sent since `before` counts only beside one sent before it: that one was asked about.
      const files = found.some(askedAbout) ? found : [];
      const shown = files.slice(0, MAX_HANDED_FILES);
      keep(viewer.client, command.stamp, key, shown);
      return {
        files: shown.map((file) => ({
          ...entryOf(file),
          ...(own.has(file.id) && { own: true as const }),
        })),
        total: files.length,
      };
    }
    if (command.after !== undefined) {
      const page = (await viewer.client.read("task.handed", {
        taskId: key,
        after: command.after,
        limit: 25,
      })) as { files: HandedFile[]; total: number; next: number | null };
      keep(viewer.client, command.stamp, key, page.files);
      return { files: page.files.map(entryOf), total: page.total, next: page.next };
    }
    const known = messages === undefined ? undefined : lists.get(messages);
    if (known !== undefined) return known;
    const files = (await allHanded(viewer.client, command.stamp, key)).map(entryOf);
    const list = { files: files.slice(0, MAX_HANDED_FILES), total: files.length };
    if (messages !== undefined) lists.set(messages, list);
    return list;
  },
} satisfies Handlers;
