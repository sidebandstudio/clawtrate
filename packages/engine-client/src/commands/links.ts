// Linking a thread in a message. The composer turns each task chosen from "@" or dragged in into a
// chip, and names the chips' tasks on the send (`linkKeys`). Only those are sent as `links`, which
// the engine lets the task's bot read: a link in the text, typed or pasted, is text and grants
// nothing.
import {
  MAX_ARCHIVED_LISTED,
  rowsReadOn,
  threadLinkMarkdown,
  type LinkedThread,
} from "@clawtrate/core";
import { LINK_ARCHIVED, LINK_GONE, type Task } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";

/**
 * The tasks a message links, from the keys of the composer's chips only, each once: the text is
 * never read for one. The engine checks each (one of its tasks, not archived, not the message's
 * own, one the sender may read) and how many, and refuses the whole message otherwise.
 */
export function linksOf(keys: readonly string[] | undefined): { links?: string[] } {
  const links = [...new Set(keys ?? [])];
  return links.length === 0 ? {} : { links };
}

/** The bot of a task the list holds. */
export const botOf = (client: EngineClient, taskId: string) =>
  Object.values(client.state.tasksByBot)
    .flat()
    .find((task) => task.key === taskId)?.botId;

/** It isn't known whether a chip's task is there: the send can be tried again as it is. */
export const LINKS_NOT_READ = "Its tasks couldn't be read. Send it again.";

/**
 * The refusal of a chip whose task the list no longer holds, in the engine's words and with what
 * became of it: archived when one of the bots' archived tasks (`botId`'s first) is it, else gone.
 * Neither is known, and no task is named, while the list is still arriving on this connection or
 * when the connection ends before the archived ones are read.
 */
async function unlisted(client: EngineClient, botId: string | undefined, key: string) {
  if (rowsReadOn(client.state) === null) return new Error(LINKS_NOT_READ);
  if (await archived(client, botId, key)) return new EngineRefusal(LINK_ARCHIVED, key, "archived");
  // Restored while the archived ones were read.
  if (botOf(client, key) !== undefined) return new Error(LINKS_NOT_READ);
  return new EngineRefusal(LINK_GONE, key, "gone");
}

async function archived(client: EngineClient, botId: string | undefined, key: string) {
  const bots = [...new Set([botId ?? [], client.state.bots.map((bot) => bot.id)].flat())];
  try {
    for (const id of bots) {
      // tasks.missing also finds a row on a removed bot. Its links are gone.
      let after: { at: number; id: string } | null = null;
      do {
        const read = { botId: id, limit: MAX_ARCHIVED_LISTED, ...(after && { after }) };
        const page = (await client.read("tasks.archived", read)) as {
          tasks: Task[];
          next: { at: number; id: string } | null;
        };
        if (page.tasks.some((task) => task.id === key)) return true;
        after = page.next;
      } while (after);
    }
  } catch (error) {
    // The engine's own no: it is not there to link.
    if (!(error instanceof EngineRefusal || error instanceof NotAvailable))
      throw new Error(LINKS_NOT_READ, { cause: error });
  }
  return false;
}

/**
 * `linksOf`, once every task is one the list holds: a chip whose task it no longer holds stops the
 * message before anything is sent, refused for that task, and its id is never sent.
 */
export async function checkedLinks(
  client: EngineClient,
  botId: string | undefined,
  keys: readonly string[] | undefined,
): Promise<{ links?: string[] }> {
  const given = linksOf(keys);
  const listed = new Set(
    Object.values(client.state.tasksByBot)
      .flat()
      .map((task) => task.key),
  );
  const missing = given.links?.find((key) => !listed.has(key));
  if (missing === undefined) return given;
  throw await unlisted(client, botId, missing);
}

export const LINK_COMMANDS = {
  /**
   * The links of these tasks, for a chip: each a task the list holds on this engine; none while
   * not connected. For a send (`refuseUnlisted`), one it no longer holds is refused, naming it.
   */
  async linkTasks(command, { client }): Promise<LinkedThread[]> {
    const { connection, tasksByBot } = client.state;
    const engineId = connection.gatewayId;
    if (connection.status !== "connected" || engineId === null) return [];
    const tasks = Object.values(tasksByBot).flat();
    const gone = command.refuseUnlisted
      ? command.keys.find((key) => !tasks.some((task) => task.key === key))
      : undefined;
    if (gone !== undefined) throw await unlisted(client, undefined, gone);
    return command.keys.flatMap((key) => {
      const task = tasks.find((each) => each.key === key);
      if (task === undefined) return [];
      // A link's label goes out with the message: this device's own credential stays out of it.
      const thread = { link: { gateway: engineId, key }, title: client.hideOwn(task.title) };
      return threadLinkMarkdown(thread.link, thread.title) === null ? [] : [thread];
    });
  },
} satisfies Handlers;
