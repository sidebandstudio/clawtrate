// Linking a thread in a message. The composer turns each task chosen from "@" or dragged in into a
// chip, and on sending writes the chips' links after the words, as the message's last paragraph
// (`withThreadLinks`). Only that paragraph's links to this engine's tasks are sent as `links`, which
// the engine lets the task's bot read: a link anywhere else in the words is text, as typed.
import { parseThreadLinkMarkdown, threadLinkMarkdown, type LinkedThread } from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import type { Handlers } from "../session.ts";

/** The last paragraph, when it is only links written as the composer writes them, a space apart. */
const LINK = String.raw`\[[^[\]\\\r\n]*\]\([^()\s]+\)`;
const CHIPS = new RegExp(String.raw`(?:^|\n\n)(${LINK}(?: ${LINK})*)$`);

/**
 * The tasks a message's chips link on the engine the client is on now, each once, in order: the
 * engine checks each, and how many.
 */
export function linksOf(client: EngineClient, text: string): { links?: string[] } {
  const engineId = client.state.connection.gatewayId;
  const block = CHIPS.exec(text)?.[1];
  if (engineId === null || block === undefined) return {};
  const keys = new Set<string>();
  for (const [markdown] of block.matchAll(new RegExp(LINK, "g"))) {
    const link = parseThreadLinkMarkdown(markdown)?.link;
    if (link?.gateway === engineId) keys.add(link.key);
  }
  return keys.size === 0 ? {} : { links: [...keys] };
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
