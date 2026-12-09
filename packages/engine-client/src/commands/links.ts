// Linking a thread in a message. The composer turns each task chosen from "@" or dragged in into a
// chip, and names the chips' tasks on the send (`linkKeys`). Only those are sent as `links`, which
// the engine lets the task's bot read: a link in the text, typed or pasted, is text and grants
// nothing.
import { parseThreadLinkMarkdown, threadLinkMarkdown, type LinkedThread } from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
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

export const LINK_COMMANDS = {
  /** The links of these tasks, for a chip: each a task the list holds on this engine. */
  async linkTasks(command, { client }): Promise<LinkedThread[]> {
    const { connection, tasksByBot } = client.state;
    const engineId = connection.gatewayId;
    if (connection.status !== "connected" || engineId === null) return [];
    const tasks = Object.values(tasksByBot).flat();
    return command.keys.flatMap((key) => {
      const task = tasks.find((each) => each.key === key);
      if (task === undefined) return [];
      const thread = { link: { gateway: engineId, key }, title: task.title };
      return threadLinkMarkdown(thread.link, thread.title) === null ? [] : [thread];
    });
  },
} satisfies Handlers;
