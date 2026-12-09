// Sending a person's message again on the engine: a turn that failed (Try again), and a message
// whose turn never started, sent again and the copy that never ran removed so the conversation
// keeps one row. Each is a new `message.send` with the same words and links; one press sends once.
import { fromBase64, type BridgeCommand, type RunRawRead } from "@clawtrate/core";
import type { Message, TaskFile } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { OutcomeUnknownError } from "../errors.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { drop, putPieces } from "./files.ts";
import { botOf, checkedLinks } from "./links.ts";

/** A message to send again that is no longer in the task, or whose turn did start. */
export const NOT_TO_RETRY = "That message is no longer available to retry.";
/** A message whose files this host no longer holds: it is never sent without them. */
export const FILES_GONE = "Its files are no longer held; attach them again.";

/** A copy sent; `kept` the engine's refusal to remove the one that never ran, `failed` a removal
 * that didn't go: either way the copy has gone out, so the press is never sent again. */
type Retried = { messageId: string; kept?: EngineRefusal; failed?: unknown };

/** The sends again under way or done, by the message they send again: one press, one send. */
const retries = new WeakMap<EngineClient, Map<string, Promise<Retried>>>();

function once(client: EngineClient, id: string, send: () => Promise<Retried>): Promise<Retried> {
  let held = retries.get(client);
  if (held === undefined) retries.set(client, (held = new Map()));
  const known = held.get(id);
  if (known !== undefined) return known;
  // Only a press that sent nothing may be pressed again: one whose send may have gone out answers
  // as it did, and is never sent twice.
  const sent = send().catch((error: unknown) => {
    if (!(error instanceof OutcomeUnknownError)) held.delete(id);
    throw error;
  });
  held.set(id, sent);
  return sent;
}

/** The person's message `id` in the task. */
function personMessage(viewer: Viewer, key: string, id: string): Message {
  const message = viewer.client.record(key)?.messages.find((each) => each.id === id);
  // Only the person's own: a check-in's or another bot's words are never sent again as theirs.
  const own = message?.role === "person" && message.checkInId === null && message.fromBot === null;
  if (message === undefined || !own) throw new Error(NOT_TO_RETRY);
  return message;
}

/**
 * A file of the message, read back from the engine a piece at a time and put again as each comes:
 * never whole in memory. One the engine no longer has is gone.
 */
async function* readBack(client: EngineClient, key: string, file: TaskFile) {
  let offset = 0;
  while (offset < file.size) {
    let read: { bytes: string; done: boolean };
    try {
      read = (await client.read("task.file", {
        taskId: key,
        fileId: file.id,
        offset,
      })) as typeof read;
    } catch (error) {
      if (error instanceof EngineRefusal) throw new Error(FILES_GONE, { cause: error });
      throw error;
    }
    const length = fromBase64(read.bytes)?.length ?? 0;
    if (length === 0) throw new Error(FILES_GONE);
    yield read.bytes;
    offset += length;
    if (read.done) break;
  }
  if (offset !== file.size) throw new Error(FILES_GONE);
}

/**
 * A new message of the same words, the tasks it linked and its files, put again from the engine's
 * copies, in one write: if any read or put fails, nothing is sent and every file put is dropped.
 */
async function sendCopy(client: EngineClient, key: string, message: Message): Promise<string> {
  // A link the person took back stays taken back.
  const keys = message.links.filter((link) => link.state !== "unlinked").map((link) => link.taskId);
  const links = await checkedLinks(client, botOf(client, key), keys);
  const fileIds: string[] = [];
  try {
    for (const file of message.files) {
      fileIds.push(await putPieces(client, key, file, readBack(client, key, file)));
    }
    const { made } = await client.command("message.send", {
      taskId: key,
      text: message.text,
      ...(fileIds.length === 0 ? {} : { files: fileIds }),
      ...links,
    });
    return made[0]!;
  } catch (error) {
    drop(client, fileIds);
    throw error;
  }
}

/**
 * The message of a turn of the task that failed or was stopped. Whether its agent's program ever had
 * it is the engine's to say: `message.delete` removes only one it never had.
 */
function endedTurnsMessage(viewer: Viewer, key: string, runId: string): Message {
  const turn = viewer.client.record(key)?.turns.find((each) => each.id === runId);
  if (turn === undefined || (turn.status !== "failed" && turn.status !== "stopped")) {
    throw new Error(NOT_TO_RETRY);
  }
  return personMessage(viewer, key, turn.messageId);
}

const sendAgain = (viewer: Viewer, key: string, messageId: string) => {
  const message = personMessage(viewer, key, messageId);
  return once(viewer.client, `${key}:${message.id}`, async () => ({
    messageId: await sendCopy(viewer.client, key, message),
  }));
};

/** The command a not-run card sends: its type is one of two, so it is typed here whole. */
type NotRun = Extract<BridgeCommand, { type: "retryNotRun" | "dismissNotRun" }>;

/**
 * Sent again, then the copy that never ran removed; when the engine keeps it, both rows stay and
 * the engine's words say why.
 */
async function retryNotRun(command: NotRun, viewer: Viewer): Promise<void> {
  if (command.stamp !== undefined) heldTo(viewer.client, command.stamp);
  const key = viewer.mine(command.key);
  const message = endedTurnsMessage(viewer, key, command.runId);
  const { client } = viewer;
  const retried = await once(client, `${key}:${message.id}`, async () => {
    const messageId = await sendCopy(client, key, message);
    try {
      await client.command("message.delete", { messageId: message.id });
      return { messageId };
    } catch (error) {
      return error instanceof EngineRefusal
        ? { messageId, kept: error }
        : { messageId, failed: error };
    }
  });
  if (retried.kept !== undefined) throw new Error(retried.kept.reason);
  if (retried.failed !== undefined) throw retried.failed;
}

/** The message that never ran removed, with its files and links. */
async function dismissNotRun(command: NotRun, viewer: Viewer): Promise<void> {
  if (command.stamp !== undefined) heldTo(viewer.client, command.stamp);
  const key = viewer.mine(command.key);
  const message = endedTurnsMessage(viewer, key, command.runId);
  await viewer.client.command("message.delete", { messageId: message.id });
}

export const RETRY_COMMANDS = {
  async sendAgain(command, viewer) {
    const key = viewer.mine(command.key);
    return { messageId: (await sendAgain(viewer, key, command.messageId)).messageId };
  },
  async retryMessage(command, viewer) {
    const key = viewer.mine(command.key);
    await sendAgain(viewer, key, command.messageId);
  },
  // A command of two types is never its own in `Handlers`' table: each is answered as it is.
  retryNotRun: retryNotRun as unknown as NonNullable<Handlers["retryNotRun"]>,
  dismissNotRun: dismissNotRun as unknown as NonNullable<Handlers["dismissNotRun"]>,
  /** The engine keeps a failed turn's sentence, never its program's raw output. */
  async readRunRaw(command, viewer): Promise<RunRawRead> {
    viewer.mine(command.key);
    return { status: "not-kept", holds: null };
  },
} satisfies Handlers;
