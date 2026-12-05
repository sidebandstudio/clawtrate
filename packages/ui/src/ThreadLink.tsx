// A thread's link in a message (`thread-link.ts`), drawn as the thread: its title now, opening it
// on a press as its row in the list does. A link to a thread the list doesn't hold on this gateway
// keeps the title it was written with and says why it opens nothing.

import { createContext, useContext } from "react";
import {
  THREAD_LINK_WORDS,
  threadChip,
  type Bot,
  type Task,
  type ThreadLink,
} from "@clawtrate/core";
import { LinkIcon } from "./icons.tsx";

/** What a link needs from the shell: the gateway its list was read from, that list, and a row's press. */
export type ThreadLinks = {
  gatewayId: string | null;
  tasks: readonly Pick<Task, "key" | "botId" | "title">[];
  open: (botId: string, key: string) => void;
};

export const ThreadLinksContext = createContext<ThreadLinks | null>(null);

/**
 * The tasks a link may open: those of the bots the sidebar lists (`selection.listed`), so a link
 * opens nothing the list doesn't show. A thread of a bot left out reads as gone.
 */
export function listedThreads(
  listed: readonly Pick<Bot, "id">[],
  tasksByBot: Readonly<Record<string, readonly Task[]>>,
): Task[] {
  return listed.flatMap((bot) => (Object.hasOwn(tasksByBot, bot.id) ? tasksByBot[bot.id]! : []));
}

/** A thread link as a chip; outside a conversation, where nothing opens a thread, its title only. */
export function ThreadLinkChip({ link, title }: { link: ThreadLink; title: string }) {
  const links = useContext(ThreadLinksContext);
  if (!links) return <>{title}</>;
  const chip = threadChip(link, title, links.gatewayId, links.tasks);
  if (chip.state === "open")
    return (
      <button
        type="button"
        className="thread-link"
        onClick={() => links.open(chip.botId, chip.key)}
      >
        <LinkIcon />
        <b>{chip.title}</b>
      </button>
    );
  return (
    <span className="thread-link" data-state={chip.state}>
      <b>{chip.title}</b>
      <span>{THREAD_LINK_WORDS[chip.state]}</span>
    </span>
  );
}
