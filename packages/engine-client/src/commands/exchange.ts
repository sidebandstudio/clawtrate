// The whole exchange between a task's bot and another (#4326): the engine's `task.exchange`, a page
// at a time, and the files its messages carry, which are the other bot's tasks' own.
import { cleanFileName, type ExchangeRead } from "@clawtrate/core";
import type { Exchange, TaskFile } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

/** The files of the exchanges each client read, by their task and their own id. */
const files = new WeakMap<EngineClient, Map<string, TaskFile>>();
const keyOf = (taskId: string, fileId: string) => `${taskId}\n${fileId}`;

/** A file of an exchange this client read, which can be opened with its task not open. */
export const exchangedFile = (
  client: EngineClient,
  taskId: string,
  fileId: string,
): TaskFile | undefined => files.get(client)?.get(keyOf(taskId, fileId));

export const EXCHANGE_COMMANDS = {
  async readExchange(command, viewer): Promise<ExchangeRead> {
    const { client } = viewer;
    heldTo(client, command.stamp);
    const { botId, before, startedKey } = command;
    let read: Exchange;
    try {
      read = (await client.read("task.exchange", {
        taskId: viewer.mine(command.key),
        botId,
        ...(before && { before }),
        ...(startedKey !== undefined && { startedTaskId: startedKey }),
      })) as Exchange;
    } catch (error) {
      if (error instanceof NotAvailable) return { status: "unsupported" };
      throw error;
    }
    const held = files.get(client) ?? new Map<string, TaskFile>();
    files.set(client, held);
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
        files: message.files.map((file) => {
          held.set(keyOf(message.taskId, file.id), file);
          return {
            artifactId: file.id,
            name: cleanFileName(file.name),
            mimeType: file.type,
            sizeBytes: file.size,
            sentAt: message.at,
          };
        }),
        ...(message.cut && { cut: true as const }),
        ...(message.replyGone && { replyGone: true as const }),
      })),
    };
  },
} satisfies Handlers;
