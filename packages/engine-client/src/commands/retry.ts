// Sending a person's message again on the engine: a turn that failed (Try again), and a message
// whose turn never started, sent again and the copy that never ran removed so the conversation
// keeps one row. Each is a new `message.send` with the same words, links and files, the files named
// by the ids the engine holds them under: nothing is read back or put again. The copy's command id
// is made from the message's own (`sendAgainId`): the record says which message it is again, also
// after a restart and on every device, and one pressed twice, wherever, goes once. The engine takes
// along what else the person said into that run, from its record (`sendsRunAgain`).
import {
  SENT_AGAIN,
  sendAgainId,
  sendAgainPrefix,
  unsureSend,
  type BridgeCommand,
  type RetryTarget,
  type RunRawRead,
} from "@clawtrate/core";
import { saidInto, type Message } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { OutcomeUnknownError } from "../errors.ts";
import { briefOf } from "../fold/transcript.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { inTask } from "./task-list.ts";
import { botOf, checkedLinks } from "./links.ts";

/** A message to send again that is no longer in the task, or whose turn did start. */
export const NOT_TO_RETRY = "That message is no longer available to retry.";

/** A weekly exception never lifts a hold to a previous run or the destination shown now. */
type How = {
  pastWeekLimit?: true | undefined;
  asRun?: string | undefined;
  retryOn?: RetryTarget | undefined;
  withoutApp?: string;
};

/** A copy sent; `kept` the engine's refusal to remove the one that never ran, `failed` a removal
 * that didn't go: either way the copy has gone out, so the press is never sent again. */
type Retried = { messageId: string; kept?: EngineRefusal; failed?: unknown };

/**
 * How many ids in a row a press goes under (`sendAgainId`), from the first. The engine keeps what
 * it answered under each: a refusal, or a copy that was taken back since, moves the press on to the
 * next. Past them it goes under an id of its own, so the refusal a person reads is always today's.
 */
const COUNTED_ATTEMPTS = 4;

/** Said when nothing was sent, as an earlier copy may be among the messages let go. */
export const COPY_NOT_LOOKED_FOR =
  "Couldn't check whether this message was already sent again. Try again.";

/** The engine took a copy under this id before, and that one is no longer in the chat. */
class CopyGone extends Error {}

/** The sends again under way, or whose outcome is unknown, by the message they send again. */
const retries = new WeakMap<EngineClient, Map<string, Promise<Retried>>>();

/** The copy of `message` in the chat, sent from any device: by the id it went under. */
const copyOf = (
  client: EngineClient,
  key: string,
  message: Pick<Message, "id">,
): Message | undefined => client.record(key)?.messages.find(isCopyOf(message));
const isCopyOf =
  (message: Pick<Message, "id">) =>
  ({ commandId }: Message): boolean =>
    commandId?.startsWith(sendAgainPrefix(message.id)) === true;

/** A press while the one before it is still out, or may have gone out, is that one. */
function once(
  client: EngineClient,
  key: string,
  message: Message,
  send: () => Promise<Retried>,
): Promise<Retried> {
  const id = `${key}:${message.id}`;
  let held = retries.get(client);
  if (held === undefined) retries.set(client, (held = new Map()));
  const known = held.get(id);
  if (known !== undefined) return known;
  const sent = send().then(
    (retried) => {
      held.delete(id);
      return retried;
    },
    (error: unknown) => {
      if (!(error instanceof OutcomeUnknownError || unsureSend(error))) held.delete(id);
      throw error;
    },
  );
  held.set(id, sent);
  return sent;
}

/** The person's message `id` in the task. */
function personMessage(viewer: Viewer, key: string, id: string): Message {
  const record = viewer.client.record(key);
  const message = record?.messages.find((each) => each.id === id);
  // Only the person's own: a check-in's words, another bot's, or the brief its bot started the task
  // with are never sent again as theirs.
  const own =
    message?.role === "person" &&
    message.checkInId === null &&
    message.fromBot === null &&
    briefOf(record!) !== id;
  if (message === undefined || !own) throw new Error(NOT_TO_RETRY);
  return message;
}

/** All that goes with `message`, as its row shows it: it alone on an engine that takes no more along. */
function goingWith(client: EngineClient, key: string, message: Message): Message[] {
  const record = client.record(key);
  if (client.state.connection.sendsRunAgain !== true || record === undefined) return [message];
  const runs = record.turns.filter((turn) => turn.messageId === message.id);
  const went = (id: string) => copyOf(client, key, { id }) !== undefined;
  return saidInto(message, new Set(runs.map(({ id }) => id)), record.messages, went);
}

/**
 * A new message of the same words, the tasks it linked and its files, by the ids the engine holds
 * them under. A file the engine no longer holds refuses the whole send, in its words.
 */
function sendCopy(
  client: EngineClient,
  key: string,
  message: Message,
  { pastWeekLimit, asRun, retryOn, withoutApp }: How,
  id: string,
): Promise<string> {
  const all = goingWith(client, key, message);
  const given = all.flatMap((each) => each.files);
  const attachments = given.map((file) => ({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
  }));
  const files = given.map((file) => ({ fileId: file.id }));
  const answered = message.replyTo?.messageId;
  const app = message.app === withoutApp ? undefined : message.app;
  return client.sending(
    key,
    {
      text: all.flatMap(({ text }) => (text.trim() === "" ? [] : [text])).join("\n\n"),
      attachments,
      files,
      ...(app && { app }),
      quotes: message.quotes,
      ...(answered && { replyToId: answered }),
    },
    async (outgoing) => {
      // A link the person took back stays taken back.
      const keys = message.links
        .filter((link) => link.state !== "unlinked")
        .map((link) => link.taskId);
      const links = await checkedLinks(client, botOf(client, key), keys);
      const payload = {
        taskId: key,
        text: message.text,
        // The engine takes one copy of it, whichever device sends one and under whatever id. It also
        // keeps whether that one was an instruction: a copy of an answer doesn't say so itself.
        again: message.id,
        ...(app && { app }),
        ...(message.quotes?.length && { quotes: message.quotes }),
        ...(message.files.length === 0 ? {} : { files: message.files.map((file) => file.id) }),
        ...(answered !== undefined && { replyTo: answered }),
        ...links,
        ...(pastWeekLimit && { pastWeekLimit }),
        ...(asRun !== undefined && { asRun }),
        ...(retryOn !== undefined && { retryOn }),
      };
      const { made, committed } = await client.command("message.send", payload, outgoing);
      // Its event comes before its answer: a chat that lacks it by now has lost it.
      const chat = committed === false ? client.record(key) : undefined;
      if (chat && !chat.messages.some((each) => each.id === made[0])) {
        // Let go while older messages are read isn't lost: the engine says.
        if (!chat.gap || !(await inTask(client, key, made[0]!))) throw new CopyGone();
        client.landed(key, outgoing.id);
      }
      return made[0]!;
    },
    id,
  );
}

/** The copy of `message` in the chat, sent now unless it is there: its id. */
async function sentAgain(
  client: EngineClient,
  key: string,
  message: Message,
  how: How,
): Promise<string> {
  const there = copyOf(client, key, message);
  if (there !== undefined) return there.id;
  for (let attempt = 1; attempt <= COUNTED_ATTEMPTS; attempt += 1) {
    try {
      return await sendCopy(client, key, message, how, sendAgainId(message.id, attempt));
    } catch (error) {
      if (!(error instanceof CopyGone || error instanceof EngineRefusal)) throw error;
    }
  }
  // One that went under an id of its own may stand in what was let go below the message, or have
  // come while that was looked through.
  const gap = client.record(key)?.gap;
  if (gap && message.ordinal < gap.before) {
    const copy = await client.findLetGo(key, isCopyOf(message)).catch(() => {
      // Nothing was sent: the next press looks again.
      throw new Error(COPY_NOT_LOOKED_FOR);
    });
    const now = copy ?? copyOf(client, key, message)?.id;
    if (now !== undefined) return now;
  }
  return sendCopy(client, key, message, how, sendAgainId(message.id));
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

const sendAgain = (viewer: Viewer, key: string, messageId: string, how: How = {}) => {
  const message = personMessage(viewer, key, messageId);
  return once(viewer.client, key, message, async () => ({
    messageId: await sentAgain(viewer.client, key, message, how),
  }));
};

/** The engine's answers of a fault of its own, after which what was asked may have been done. */
const MAY_BE_DONE = /^failed$|It isn't known whether this was done\./;

/** The command a not-run card sends: its type is one of two, so it is typed here whole. */
type NotRun = Extract<BridgeCommand, { type: "retryNotRun" | "dismissNotRun" }>;

/**
 * Sent again unless its copy is there, then the one that never ran removed; when the engine keeps
 * it, both rows stay and the engine's words say why.
 */
async function retryNotRun(command: NotRun, viewer: Viewer): Promise<void> {
  if (command.stamp !== undefined) heldTo(viewer.client, command.stamp);
  const key = viewer.mine(command.key);
  const message = endedTurnsMessage(viewer, key, command.runId);
  const { client } = viewer;
  const retried = await once(client, key, message, async () => {
    const messageId = await sentAgain(client, key, message, command);
    try {
      await client.command("message.delete", { messageId: message.id });
      return { messageId };
    } catch (error) {
      // Another device sent it too, and removed it first.
      const gone = !client.record(key)?.messages.some((each) => each.id === message.id);
      if (error instanceof EngineRefusal && gone) return { messageId };
      return error instanceof EngineRefusal
        ? { messageId, kept: error }
        : { messageId, failed: error };
    }
  });
  // Either way its copy went, which comes first: why alone reads as if nothing was sent.
  const refused = retried.kept?.reason;
  if (refused !== undefined && !MAY_BE_DONE.test(refused))
    throw new Error(`${SENT_AGAIN} The original couldn't be removed. ${refused}`);
  if (refused !== undefined || retried.failed !== undefined)
    throw new Error(`${SENT_AGAIN} Clawtrate couldn't confirm that the original was removed.`);
}

/** Its card put away on this device: the message stays, with its files and links. */
async function dismissNotRun(): Promise<void> {}

export const RETRY_COMMANDS = {
  async sendAgain(command, viewer) {
    const key = viewer.mine(command.key);
    return { messageId: (await sendAgain(viewer, key, command.messageId, command)).messageId };
  },
  async sendAtReset(command, viewer) {
    const taskId = viewer.mine(command.key);
    const { runId: turnId, cancel } = command;
    if (cancel) await viewer.client.command("turn.retry.cancel", { turnId });
    else await viewer.client.command("message.at-reset", { taskId, turnId });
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
