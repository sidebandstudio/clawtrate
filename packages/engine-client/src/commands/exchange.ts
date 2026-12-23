// The whole exchange between a task's bot and another (#4326): the engine's `task.exchange`, a page
// at a time, and the files its messages carry, which are the other bot's tasks' own.
import type { ExchangeRead } from "@clawtrate/core";
import type { Exchange, TaskFile } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import { shownFileName } from "../fold/cards.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

/** A file a task's conversation shows, and the task whose file it is on the engine. */
export type ShownFile = Pick<TaskFile, "id" | "name" | "type" | "size"> & { taskId: string };

/** The most ways to a file held, two for each: the oldest go first (`holdShown`). */
export const MAX_SHOWN_FILES = 4_000;

/** The files of the exchanges each client read, by a task that shows them and their own id. */
const files = new WeakMap<EngineClient, Map<string, ShownFile>>();
const keyOf = (taskId: string, fileId: string) => `${taskId}\n${fileId}`;

/**
 * A file read from another bot's task, shown in `taskId`: read from there or there. Past the limit
 * the oldest go, but none that a task open here shows: what is on the screen can be opened.
 */
export function holdShown(client: EngineClient, taskId: string, file: ShownFile): void {
  const held = files.get(client) ?? new Map<string, ShownFile>();
  files.set(client, held);
  for (const key of [keyOf(file.taskId, file.id), keyOf(taskId, file.id)]) {
    held.delete(key);
    held.set(key, file);
  }
  if (held.size <= MAX_SHOWN_FILES) return;
  const open = Object.keys(client.state.transcripts);
  for (const [key, { id }] of held) {
    if (held.size <= MAX_SHOWN_FILES) return;
    if (!open.some((each) => held.has(keyOf(each, id)))) held.delete(key);
  }
}

/**
 * A file of an exchange this client read: by the other bot's task, whose file it is and which needn't
 * be open, or by the task the exchange was read in, whose Messaged card shows it.
 */
export const exchangedFile = (
  client: EngineClient,
  taskId: string,
  fileId: string,
): ShownFile | undefined => files.get(client)?.get(keyOf(taskId, fileId));

export const EXCHANGE_COMMANDS = {
  async readExchange(command, viewer): Promise<ExchangeRead> {
    const { client } = viewer;
    heldTo(client, command.stamp);
    const { botId, before, startedKey } = command;
    const taskId = viewer.mine(command.key);
    let read: Exchange;
    try {
      read = (await client.read("task.exchange", {
        taskId,
        botId,
        ...(before && { before }),
        ...(startedKey !== undefined && { startedTaskId: startedKey }),
      })) as Exchange;
    } catch (error) {
      if (error instanceof NotAvailable) return { status: "unsupported" };
      throw error;
    }
    return {
      status: "page",
      asked: read.asked,
      earlier: read.earlier,
      ...(read.older && { older: true as const }),
      messages: read.messages.map((message) => ({
        id: message.id,
        botId: message.botId,
        taskKey: message.taskId,
        text: client.hideOwn(message.text),
        at: message.at,
        files: [
          ...message.files.map((file) => {
            holdShown(client, taskId, { ...file, taskId: message.taskId });
            return {
              artifactId: file.id,
              name: shownFileName(file.name),
              mimeType: file.type,
              sizeBytes: file.size,
              sentAt: message.at,
            };
          }),
          // Gone with the other bot's task: only their names are left.
          ...(message.fileNames ?? []).map((name) => ({
            artifactId: null,
            name: shownFileName(name),
            mimeType: null,
            sizeBytes: null,
            sentAt: message.at,
          })),
        ],
        ...(message.cut && { cut: true as const }),
        ...(message.replyGone && { replyGone: true as const }),
      })),
    };
  },
} satisfies Handlers;
