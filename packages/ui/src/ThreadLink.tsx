// A thread's link (`thread-link.ts`), drawn as the thread: its bot's face and its title now, in a
// message and in the composer alike. In a message it opens the thread on a press as its row in the
// list does. A link to a thread the list doesn't hold on this gateway keeps the title it was
// written with and says why it opens nothing.

import { createContext, useContext } from "react";
import {
  THREAD_LINK_WORDS,
  threadChip,
  type Bot,
  type Task,
  type ThreadChip,
  type ThreadLink,
} from "@clawtrate/core";
import { Avatar } from "./Avatar.tsx";
import { LinkIcon } from "./icons.tsx";

/**
 * What a link needs from the shell: the gateway its list was read from, that list, a row's press,
 * and each bot by its id, for its face.
 */
export type ThreadLinks = {
  gatewayId: string | null;
  tasks: readonly Pick<Task, "key" | "botId" | "title" | "updatedAt">[];
  open: (botId: string, key: string) => void;
  bot: (botId: string) => Bot | null;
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

/** A link's chip as the list holds it now; with no shell, as the link was written. */
export function useThreadChip(link: ThreadLink, title: string): ThreadChip {
  const links = useContext(ThreadLinksContext);
  return threadChip(link, title, links?.gatewayId ?? null, links?.tasks ?? []);
}

/** What a chip shows: the bot's face and the thread's title, or the title and why it can't open. */
export function ThreadChipFace({ chip }: { chip: ThreadChip }) {
  const links = useContext(ThreadLinksContext);
  if (chip.state !== "open")
    return (
      <>
        <b>{chip.title}</b>
        <span>{THREAD_LINK_WORDS[chip.state]}</span>
      </>
    );
  const bot = links?.bot(chip.botId) ?? null;
  return (
    <>
      {bot ? <Avatar bot={bot} className="thread-link-face" /> : <LinkIcon />}
      <b>{chip.title}</b>
    </>
  );
}

/** A thread link in a message, as a chip; outside a conversation, where nothing opens a thread, its title only. */
export function ThreadLinkChip({ link, title }: { link: ThreadLink; title: string }) {
  const links = useContext(ThreadLinksContext);
  const chip = useThreadChip(link, title);
  if (!links) return <>{title}</>;
  if (chip.state === "open")
    return (
      <button
        type="button"
        className="thread-link"
        onClick={() => links.open(chip.botId, chip.key)}
      >
        <ThreadChipFace chip={chip} />
      </button>
    );
  return (
    <span className="thread-link" data-state={chip.state}>
      <ThreadChipFace chip={chip} />
    </span>
  );
}
